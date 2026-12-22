import { installProfileCommand, manualInstallInstructions, APPIMAGE_PROFILE_PATH } from './appImageSandboxProfile';

export interface SetupMessage {
  type: 'info' | 'warning' | 'error';
  message: string;
  detail: string;
  buttons: string[];
}

/** What the setup needs from the system, so a test can supply a fake. */
export interface SandboxSetupDeps {
  /** Shows a native message box and resolves with the index of the button pressed. */
  showMessage(message: SetupMessage): Promise<number>;
  /** True when `pkexec` (polkit's graphical password prompt) is on this system. */
  pkexecAvailable(): boolean;
  /** Runs a program as root through `pkexec` and resolves with its exit code, or null when it could not be started. */
  runWithPkexec(program: string, args: string[]): Promise<number | null>;
  log(message: string): void;
}

/** `pkexec` exits 126 when the person dismissed the password prompt and 127 when they could not be authorized. */
const PKEXEC_DISMISSED = 126;
const PKEXEC_NOT_AUTHORIZED = 127;

/** Exit codes the launcher script reads: 0 starts Basil, anything else ends the launch. */
export const SETUP_COMPLETED = 0;
export const SETUP_DECLINED = 1;

const EXPLANATION: SetupMessage = {
  type: 'info',
  message: 'Basil needs one-time permission to run safely on this system',
  detail:
    'Basil shows web pages, email, and agent output inside a protective sandbox. Ubuntu 23.10 and later blocks that sandbox for programs that do not have a security profile, so Basil has to add one for this AppImage.\n\nThe profile is a small text file in /etc/apparmor.d. It restricts nothing; it only lets Basil use the sandbox. Your system will ask for your password to add it, and Basil will not ask again.',
  buttons: ['Continue', 'Quit'],
};

/**
 * The one-time setup the AppImage launcher runs, with Chromium's own sandbox disabled for this dialog only because it opens no web content. It explains what is needed, asks the system for the password through `pkexec`, and reports whether Basil may start.
 */
export async function runSandboxSetup(deps: SandboxSetupDeps): Promise<number> {
  if ((await deps.showMessage(EXPLANATION)) !== 0) return SETUP_DECLINED;

  if (!deps.pkexecAvailable()) {
    deps.log('pkexec is not available; showing the manual instructions.');
    await deps.showMessage({
      type: 'warning',
      message: 'Basil could not ask for your password',
      detail: `This system has no graphical password prompt (pkexec). Run these commands in a terminal, then open Basil again:\n\n${manualInstallInstructions()}\n\nThe Basil .deb package does this step for you.`,
      buttons: ['Quit'],
    });
    return SETUP_DECLINED;
  }

  const { program, args } = installProfileCommand();
  for (;;) {
    const code = await deps.runWithPkexec(program, args);
    if (code === 0) {
      deps.log(`Installed ${APPIMAGE_PROFILE_PATH}.`);
      return SETUP_COMPLETED;
    }
    deps.log(`The profile install ended with ${code === null ? 'no exit code' : `code ${code}`}.`);
    const dismissed = code === PKEXEC_DISMISSED || code === PKEXEC_NOT_AUTHORIZED;
    const retry = await deps.showMessage({
      type: 'warning',
      message: dismissed ? 'Basil was not given permission' : 'Basil could not add its security profile',
      detail: dismissed
        ? 'The password prompt was closed or the password was not accepted. Basil cannot start safely without this permission.'
        : 'The system rejected the profile, or AppArmor is not running. The Basil .deb package installs a profile that is known to load on this system.',
      buttons: ['Try Again', 'Quit'],
    });
    if (retry !== 0) return SETUP_DECLINED;
  }
}
