import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPIMAGE_PROFILE_MARKER, APPIMAGE_PROFILE_PATH, appImageProfileText, installProfileCommand, manualInstallInstructions } from './appImageSandboxProfile';
import { runSandboxSetup, SETUP_COMPLETED, SETUP_DECLINED, type SandboxSetupDeps, type SetupMessage } from './appImageSandboxSetup';

interface Fake {
  deps: SandboxSetupDeps;
  messages: SetupMessage[];
  pkexecRuns: { program: string; args: string[] }[];
}

function fake(options: { answers: number[]; pkexec?: boolean; codes?: (number | null)[] }): Fake {
  const answers = [...options.answers];
  const codes = [...(options.codes ?? [0])];
  const messages: SetupMessage[] = [];
  const pkexecRuns: { program: string; args: string[] }[] = [];
  const deps: SandboxSetupDeps = {
    showMessage: async (message) => {
      messages.push(message);
      return answers.shift() ?? message.buttons.length - 1;
    },
    pkexecAvailable: () => options.pkexec ?? true,
    runWithPkexec: async (program, args) => {
      pkexecRuns.push({ program, args });
      return codes.shift() ?? 1;
    },
    log: () => undefined,
  };
  return { deps, messages, pkexecRuns };
}

describe('the AppImage AppArmor profile', () => {
  it('grants only userns and attaches to both AppImage folder patterns', () => {
    const text = appImageProfileText();
    expect(text).toContain(APPIMAGE_PROFILE_MARKER);
    expect(text).toContain('profile basil-appimage /{tmp/.mount_*,tmp/appimage_extracted_*}/basil.bin flags=(unconfined) {');
    expect(text).toContain('  userns,');
    expect(text.split('\n').filter((line) => line.trim() === 'userns,')).toHaveLength(1);
  });

  it('keeps the launcher script and the profile on the same version marker', () => {
    const launcher = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'build', 'linux', 'appimage-launcher.sh'), 'utf-8');
    expect(launcher).toContain(`marker='${APPIMAGE_PROFILE_MARKER}'`);
  });

  it('installs through a fixed root script with the profile and path as arguments', () => {
    const { program, args } = installProfileCommand();
    expect(program).toBe('/bin/sh');
    expect(args[0]).toBe('-c');
    expect(args[1]).not.toContain(APPIMAGE_PROFILE_PATH);
    expect(args[1]).not.toContain('userns');
    expect(args[3]).toBe(appImageProfileText());
    expect(args[4]).toBe(APPIMAGE_PROFILE_PATH);
    expect(args[1]).toContain('rm -f "$2"; exit 1');
  });

  it('offers manual instructions that carry the full profile', () => {
    const text = manualInstallInstructions();
    expect(text).toContain(`sudo apparmor_parser -r ${APPIMAGE_PROFILE_PATH}`);
    expect(text).toContain('userns,');
  });
});

describe('the one-time sandbox setup', () => {
  it('quits without touching the system when the person declines the explanation', async () => {
    const { deps, pkexecRuns, messages } = fake({ answers: [1] });
    expect(await runSandboxSetup(deps)).toBe(SETUP_DECLINED);
    expect(pkexecRuns).toHaveLength(0);
    expect(messages).toHaveLength(1);
  });

  it('installs the profile after the person continues and the password is accepted', async () => {
    const { deps, pkexecRuns } = fake({ answers: [0], codes: [0] });
    expect(await runSandboxSetup(deps)).toBe(SETUP_COMPLETED);
    expect(pkexecRuns).toHaveLength(1);
    expect(pkexecRuns[0]?.program).toBe('/bin/sh');
  });

  it('lets the person try again after dismissing the password prompt', async () => {
    const { deps, pkexecRuns, messages } = fake({ answers: [0, 0], codes: [126, 0] });
    expect(await runSandboxSetup(deps)).toBe(SETUP_COMPLETED);
    expect(pkexecRuns).toHaveLength(2);
    expect(messages[1]?.message).toBe('Basil was not given permission');
  });

  it('ends the launch when the person quits after a failed attempt', async () => {
    const { deps, pkexecRuns } = fake({ answers: [0, 1], codes: [127] });
    expect(await runSandboxSetup(deps)).toBe(SETUP_DECLINED);
    expect(pkexecRuns).toHaveLength(1);
  });

  it('names a rejected profile separately from a dismissed prompt, and treats a failed start as a failure', async () => {
    const { deps, messages } = fake({ answers: [0, 1], codes: [null] });
    expect(await runSandboxSetup(deps)).toBe(SETUP_DECLINED);
    expect(messages[1]?.message).toBe('Basil could not add its security profile');
  });

  it('shows manual instructions and ends the launch when pkexec is missing', async () => {
    const { deps, messages, pkexecRuns } = fake({ answers: [0], pkexec: false });
    expect(await runSandboxSetup(deps)).toBe(SETUP_DECLINED);
    expect(pkexecRuns).toHaveLength(0);
    expect(messages[1]?.detail).toContain('sudo apparmor_parser -r');
  });
});
