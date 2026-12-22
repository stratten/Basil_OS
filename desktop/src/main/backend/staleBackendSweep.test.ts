import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { sweepLeftoverBackends, systemProcessOps, type SweepProcessOps } from './staleBackendSweep';

function fakeOps(initial: { pids: number[]; ignoresTerm?: number[] }) {
  const alive = new Set(initial.pids);
  const signals: Array<[number, string]> = [];
  const patterns: string[] = [];
  const ops: SweepProcessOps = {
    findByCommandLine: async (pattern) => {
      patterns.push(pattern);
      return [...alive];
    },
    isAlive: (pid) => alive.has(pid),
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      if (signal === 'SIGKILL' || !initial.ignoresTerm?.includes(pid)) alive.delete(pid);
    },
    sleep: async () => {},
  };
  return { ops, signals, patterns, alive };
}

const base = { pythonExecutable: '/Applications/Basil.app/Contents/Resources/backend/python/bin/python3', entryModule: 'api.main' };

describe('sweepLeftoverBackends', () => {
  it('ends a leftover with SIGTERM and does not escalate when it exits', async () => {
    const { ops, signals } = fakeOps({ pids: [4101] });
    const result = await sweepLeftoverBackends({ ...base, protectedPids: [1, 2], ops });
    expect(result).toEqual([4101]);
    expect(signals).toEqual([[4101, 'SIGTERM']]);
  });

  it('kills a process that ignores SIGTERM after the grace period', async () => {
    const { ops, signals } = fakeOps({ pids: [4101], ignoresTerm: [4101] });
    await sweepLeftoverBackends({ ...base, protectedPids: [], ops, graceMilliseconds: 300 });
    expect(signals).toEqual([[4101, 'SIGTERM'], [4101, 'SIGKILL']]);
  });

  it('never signals a protected pid, such as the host and its parent', async () => {
    const { ops, signals } = fakeOps({ pids: [10, 20, 4101] });
    const result = await sweepLeftoverBackends({ ...base, protectedPids: [10, 20], ops });
    expect(result).toEqual([4101]);
    expect(signals.map(([pid]) => pid)).toEqual([4101]);
  });

  it('does nothing when no leftover exists', async () => {
    const { ops, signals } = fakeOps({ pids: [] });
    expect(await sweepLeftoverBackends({ ...base, protectedPids: [], ops })).toEqual([]);
    expect(signals).toEqual([]);
  });

  it('matches this bundle interpreter and module, with the path escaped as a literal', async () => {
    const { ops, patterns } = fakeOps({ pids: [] });
    await sweepLeftoverBackends({ ...base, pythonExecutable: '/Applications/Basil (1).app/python3', protectedPids: [], ops });
    expect(patterns[0]).toBe('/Applications/Basil \\(1\\)\\.app/python3 -m api\\.main( |$)');
  });

  it('reports a listing failure and carries on without signaling', async () => {
    const messages: string[] = [];
    const ops: SweepProcessOps = {
      findByCommandLine: async () => {
        throw new Error('pgrep is missing');
      },
      isAlive: () => true,
      signal: () => {
        throw new Error('must not signal');
      },
      sleep: async () => {},
    };
    expect(await sweepLeftoverBackends({ ...base, protectedPids: [], ops, log: (m) => messages.push(m) })).toEqual([]);
    expect(messages[0]).toContain('pgrep is missing');
  });

  it.runIf(process.platform !== 'win32')('finds and ends a real process through pgrep, and leaves an unrelated one alone', async () => {
    const marker = `basil-sweep-test-${process.pid}-${Date.now()}`;
    const leftover = spawn('/bin/sh', ['-m', '-c', 'sleep 5; sleep 1', marker], { stdio: 'ignore' });
    const bystander = spawn('sleep', ['300'], { stdio: 'ignore' });
    try {
      const exited = new Promise((resolve) => leftover.once('exit', resolve));
      const signaled = await sweepLeftoverBackends({ pythonExecutable: '/bin/sh', entryModule: `-c sleep 5; sleep 1 ${marker}`, protectedPids: [process.pid, bystander.pid ?? 0], ops: systemProcessOps });
      expect(signaled).toContain(leftover.pid);
      expect(signaled).not.toContain(bystander.pid);
      await exited;
      expect(systemProcessOps.isAlive(bystander.pid ?? 0)).toBe(true);
    } finally {
      leftover.kill('SIGKILL');
      bystander.kill('SIGKILL');
    }
  });
});
