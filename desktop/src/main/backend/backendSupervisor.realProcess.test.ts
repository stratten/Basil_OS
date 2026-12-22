import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackendLaunch } from './backendLaunchPlan';
import { BackendSupervisor } from './backendSupervisor';

/** The supervisor against real child processes, which the mocked tests cannot show: that restart really ends the old process and starts a new one, and that a backend that dies before it is ready is reported. */
describe.runIf(process.platform !== 'win32')('BackendSupervisor with real processes', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-supervisor-real-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const pids = (file: string): number[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(Number) : []);

  it('restart ends the running process and launches a new one', async () => {
    const pidFile = path.join(dir, 'pids');
    const launch: BackendLaunch = { pythonExecutable: '/bin/sh', backendEntryArgs: ['-c', `echo $$ >> '${pidFile}'; exec sleep 60`], workingDirectory: dir, environment: { PATH: process.env.PATH ?? '' } };
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    try {
      supervisor.start();
      await waitForCondition(() => pids(pidFile).length === 1);
      const [first] = pids(pidFile);
      expect(alive(first)).toBe(true);
      await supervisor.restart();
      await waitForCondition(() => pids(pidFile).length === 2);
      const [, second] = pids(pidFile);
      expect(second).not.toBe(first);
      expect(alive(first)).toBe(false);
      expect(alive(second)).toBe(true);
    } finally {
      supervisor.stop();
    }
  });

  it('reports a backend that exits before it is ready, with its exit code', async () => {
    const launch: BackendLaunch = { pythonExecutable: '/bin/sh', backendEntryArgs: ['-c', 'exit 7'], workingDirectory: dir, environment: { PATH: process.env.PATH ?? '' } };
    const failures: string[] = [];
    const supervisor = new BackendSupervisor({ launch: async () => launch, onStartFailure: (reason) => failures.push(reason) });
    try {
      supervisor.start();
      await waitForCondition(() => failures.length === 1);
      expect(failures[0]).toBe('the backend process exited with code 7');
    } finally {
      supervisor.stop();
    }
  });

  it('reports an interpreter that does not exist', async () => {
    const launch: BackendLaunch = { pythonExecutable: path.join(dir, 'no-such-python'), backendEntryArgs: ['-m', 'api.main'], workingDirectory: dir, environment: {} };
    const failures: string[] = [];
    const supervisor = new BackendSupervisor({ launch: async () => launch, onStartFailure: (reason) => failures.push(reason) });
    try {
      supervisor.start();
      await waitForCondition(() => failures.length === 1);
      expect(failures[0]).toContain('could not be started');
    } finally {
      supervisor.stop();
    }
  });
});

async function waitForCondition(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
