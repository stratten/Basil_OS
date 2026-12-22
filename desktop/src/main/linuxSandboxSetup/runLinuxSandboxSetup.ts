import { app, dialog } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import { runSandboxSetup, type SandboxSetupDeps } from './appImageSandboxSetup';

function realDeps(): SandboxSetupDeps {
  return {
    showMessage: async (message) => (await dialog.showMessageBox({ ...message, defaultId: 0, cancelId: message.buttons.length - 1 })).response,
    pkexecAvailable: () => spawnSync('pkexec', ['--version'], { stdio: 'ignore' }).status === 0,
    runWithPkexec: (program, args) =>
      new Promise((resolve) => {
        const child = spawn('pkexec', [program, ...args], { stdio: 'ignore' });
        child.once('error', () => resolve(null));
        child.once('close', (code) => resolve(code));
      }),
    log: (message) => process.stderr.write(`[BasilSandboxSetup] ${message}\n`),
  };
}

/** Runs the setup dialog and exits the process with the result the AppImage launcher script reads. */
export function runLinuxSandboxSetup(): void {
  app.setName('Basil');
  void app
    .whenReady()
    .then(() => runSandboxSetup(realDeps()))
    .then((code) => app.exit(code))
    .catch((error: unknown) => {
      process.stderr.write(`[BasilSandboxSetup] ${error instanceof Error ? error.message : String(error)}\n`);
      app.exit(1);
    });
}
