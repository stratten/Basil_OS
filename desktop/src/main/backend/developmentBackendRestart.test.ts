import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { developmentRestartScriptPath, developmentSupervisorIsRunning, runDevelopmentRestart } from './developmentBackendRestart';

describe('developmentRestartScriptPath', () => {
  const yes = () => true;
  it('accepts an absolute path to an executable file', () => {
    expect(developmentRestartScriptPath({ BASIL_DEV_BACKEND_SCRIPT: ' /repo/scripts/dev-backend.sh ' }, yes)).toBe('/repo/scripts/dev-backend.sh');
  });
  it('rejects a missing, relative or non-executable value', () => {
    expect(developmentRestartScriptPath({}, yes)).toBeNull();
    expect(developmentRestartScriptPath({ BASIL_DEV_BACKEND_SCRIPT: '' }, yes)).toBeNull();
    expect(developmentRestartScriptPath({ BASIL_DEV_BACKEND_SCRIPT: 'scripts/dev-backend.sh' }, yes)).toBeNull();
    expect(developmentRestartScriptPath({ BASIL_DEV_BACKEND_SCRIPT: '/repo/scripts/dev-backend.sh' }, () => false)).toBeNull();
  });
});

describe('developmentSupervisorIsRunning', () => {
  it('is true only while the recorded pid exists', () => {
    expect(developmentSupervisorIsRunning({ BASIL_DEV_SUPERVISOR_PID: '4242' }, (pid) => pid === 4242)).toBe(true);
    expect(developmentSupervisorIsRunning({ BASIL_DEV_SUPERVISOR_PID: '4242' }, () => false)).toBe(false);
  });
  it('treats a missing, malformed or system pid as not running', () => {
    const always = () => true;
    expect(developmentSupervisorIsRunning({}, always)).toBe(false);
    expect(developmentSupervisorIsRunning({ BASIL_DEV_SUPERVISOR_PID: 'abc' }, always)).toBe(false);
    expect(developmentSupervisorIsRunning({ BASIL_DEV_SUPERVISOR_PID: '-5' }, always)).toBe(false);
    expect(developmentSupervisorIsRunning({ BASIL_DEV_SUPERVISOR_PID: '1' }, always)).toBe(false);
  });
});

describe.runIf(process.platform !== 'win32')('runDevelopmentRestart', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-dev-restart-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const script = (body: string): string => {
    const file = path.join(dir, 'dev-backend.sh');
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };

  it('runs the script with the restart command and resolves on success', async () => {
    const marker = path.join(dir, 'args');
    const logs: string[] = [];
    await runDevelopmentRestart(script(`echo "$@" > '${marker}'; echo restarted`), { log: (message) => logs.push(message) });
    expect(fs.readFileSync(marker, 'utf-8').trim()).toBe('restart');
    expect(logs).toEqual(['Development backend restart output: restarted']);
  });

  it('rejects when the script exits with an error', async () => {
    await expect(runDevelopmentRestart(script('exit 1'))).rejects.toThrow('development backend restart script failed');
  });

  it('rejects when the script runs past the timeout', async () => {
    await expect(runDevelopmentRestart(script('sleep 5'), { timeoutMilliseconds: 100 })).rejects.toThrow('development backend restart script failed');
  });
});
