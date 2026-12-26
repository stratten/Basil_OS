import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendLaunch } from './backendLaunchPlan';
import { BackendSupervisor, restartDelayMs } from './backendSupervisor';

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill = vi.fn((_signal?: NodeJS.Signals | number) => {
    this.killed = true;
    return true;
  });
}

const spawned: Array<{ command: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv }; child: FakeChild }> = [];

vi.mock('node:child_process', () => ({
  spawn: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
    const child = new FakeChild();
    spawned.push({ command, args, options, child });
    return child;
  },
}));

const launch: BackendLaunch = { pythonExecutable: '/bundle/python3', backendEntryArgs: ['-m', 'api.main'], workingDirectory: '/bundle/backend', environment: { MARKER: '1' } };

async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe('BackendSupervisor', () => {
  let dir: string;
  beforeEach(() => {
    spawned.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-supervisor-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('starts what the launch provider describes and clears a stale port record first', async () => {
    const portFile = path.join(dir, 'server_port');
    fs.writeFileSync(portFile, '8000');
    const supervisor = new BackendSupervisor({ launch: async () => launch, portFilePath: () => portFile });
    supervisor.start();
    await flush();
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({ command: '/bundle/python3', args: ['-m', 'api.main'], options: { cwd: '/bundle/backend', env: { MARKER: '1' } } });
    expect(fs.existsSync(portFile)).toBe(false);
    supervisor.stop();
  });

  it('ignores credentials written before this launch and reads the ones the new backend writes', async () => {
    vi.stubEnv('BASIL_RUNTIME_DIR', dir);
    const credentialsPath = path.join(dir, 'backend_credentials.json');
    const tokens = (host: string) => JSON.stringify({ host_token: host, webview_token: 'w'.repeat(64), pid: 1 });
    fs.writeFileSync(credentialsPath, tokens('a'.repeat(64)));
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    // Not launched by this host (a development backend started elsewhere): whatever is on disk is read.
    expect(supervisor.getHostToken()).toBe('a'.repeat(64));
    supervisor.start();
    await flush();
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(credentialsPath, past, past);
    // The old backend's file is still on disk, and its tokens are no longer good.
    expect(supervisor.getHostToken()).toBeNull();
    fs.writeFileSync(credentialsPath, tokens('b'.repeat(64)));
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(credentialsPath, future, future);
    expect(supervisor.getHostToken()).toBe('b'.repeat(64));
    supervisor.stop();
    vi.unstubAllEnvs();
  });

  it('reads the tokens again when a backend this host did not start replaces the file', () => {
    vi.stubEnv('BASIL_RUNTIME_DIR', dir);
    const credentialsPath = path.join(dir, 'backend_credentials.json');
    const tokens = (host: string, webview: string) => JSON.stringify({ host_token: host, webview_token: webview, pid: 1 });
    fs.writeFileSync(credentialsPath, tokens('a'.repeat(64), 'c'.repeat(64)));
    const first = new Date(Date.now() - 60_000);
    fs.utimesSync(credentialsPath, first, first);
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    expect(supervisor.getHostToken()).toBe('a'.repeat(64));
    expect(supervisor.getWebviewToken()).toBe('c'.repeat(64));
    // The same file is not read again, so a half-written replacement cannot be seen without a new modified time.
    fs.writeFileSync(credentialsPath, tokens('b'.repeat(64), 'd'.repeat(64)));
    fs.utimesSync(credentialsPath, first, first);
    expect(supervisor.getHostToken()).toBe('a'.repeat(64));
    // A restart that rotates the tokens changes the file, and both getters follow it.
    const later = new Date(Date.now() - 30_000);
    fs.utimesSync(credentialsPath, later, later);
    expect(supervisor.getHostToken()).toBe('b'.repeat(64));
    expect(supervisor.getWebviewToken()).toBe('d'.repeat(64));
    // An unreadable replacement keeps the last good tokens.
    fs.writeFileSync(credentialsPath, '{not json');
    const latest = new Date(Date.now() - 10_000);
    fs.utimesSync(credentialsPath, latest, latest);
    expect(supervisor.getHostToken()).toBe('b'.repeat(64));
    vi.unstubAllEnvs();
  });

  it('keeps the backend output in a per-launch log', async () => {
    const supervisor = new BackendSupervisor({ launch: async () => launch, logsDir: () => dir });
    supervisor.start();
    await flush();
    spawned[0].child.stdout.write('out line\n');
    spawned[0].child.stderr.write('err line\n');
    await flush();
    supervisor.stop();
    spawned[0].child.emit('close');
    await flush();
    const runs = fs.readdirSync(path.join(dir, 'backend')).filter((name) => /^backend_\d{8}_\d{6}\.log$/.test(name));
    expect(runs).toHaveLength(1);
    // The log stream finishes writing asynchronously after the child closes, so wait for the content itself.
    await vi.waitFor(() => {
      const text = fs.readFileSync(path.join(dir, 'backend', runs[0]), 'utf-8');
      expect(text).toContain('out line');
      expect(text).toContain('err line');
    });
  });

  it('reports a backend that cannot be started instead of throwing, and tries again', async () => {
    vi.useFakeTimers();
    const problems: string[] = [];
    const supervisor = new BackendSupervisor({ launch: async () => launch, onProblem: (message) => problems.push(message) });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(() => spawned[0].child.emit('error', new Error('spawn /bundle/python3 ENOENT'))).not.toThrow();
    expect(problems.some((message) => message.includes('ENOENT'))).toBe(true);
    await vi.advanceTimersByTimeAsync(1600);
    expect(spawned).toHaveLength(2);
    supervisor.stop();
  });

  it('asks for a fresh launch on every restart', async () => {
    vi.useFakeTimers();
    const provider = vi.fn(async () => launch);
    const supervisor = new BackendSupervisor({ launch: provider });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    spawned[0].child.emit('exit', 1);
    await vi.advanceTimersByTimeAsync(1600);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(spawned).toHaveLength(2);
    supervisor.stop();
  });

  it('does not start anything when stopped while the launch was being prepared', async () => {
    let release: (value: BackendLaunch) => void = () => {};
    const supervisor = new BackendSupervisor({ launch: () => new Promise<BackendLaunch>((resolve) => (release = resolve)) });
    supervisor.start();
    supervisor.stop();
    release(launch);
    await flush();
    expect(spawned).toHaveLength(0);
  });

  it('does not restart a backend that exits after stop', async () => {
    vi.useFakeTimers();
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    supervisor.stop();
    spawned[0].child.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(spawned).toHaveLength(1);
  });

  it('does not restart a backend that announced its own exit', async () => {
    vi.useFakeTimers();
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    supervisor.expectExit();
    spawned[0].child.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(spawned).toHaveLength(1);
  });
});

describe('BackendSupervisor supervision', () => {
  beforeEach(() => {
    spawned.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A child that exits as soon as it is sent `exitOn`. */
  function exitsOn(index: number, exitOn: NodeJS.Signals): void {
    spawned[index].child.kill.mockImplementation((signal?: NodeJS.Signals | number) => {
      spawned[index].child.killed = true;
      if (signal === exitOn) spawned[index].child.emit('exit', null, signal);
      return true;
    });
  }

  it('sweeps leftovers before every launch', async () => {
    const order: string[] = [];
    const supervisor = new BackendSupervisor({
      sweepLeftovers: async (swept) => {
        expect(swept).toBe(launch);
        order.push('sweep');
      },
      launch: async () => {
        order.push('launch');
        return launch;
      },
    });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    spawned[0].child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(1600);
    expect(order).toEqual(['launch', 'sweep', 'launch', 'sweep']);
    supervisor.stop();
  });

  it('still launches when the sweep fails, and says so', async () => {
    const problems: string[] = [];
    const supervisor = new BackendSupervisor({
      sweepLeftovers: async () => {
        throw new Error('pgrep missing');
      },
      launch: async () => launch,
      onProblem: (message) => problems.push(message),
    });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(spawned).toHaveLength(1);
    expect(problems.some((message) => message.includes('pgrep missing'))).toBe(true);
    supervisor.stop();
  });

  it('reports a start failure once, with the exit code, while the backend keeps being restarted', async () => {
    const failures: string[] = [];
    const supervisor = new BackendSupervisor({ launch: async () => launch, onStartFailure: (reason) => failures.push(reason) });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    spawned[0].child.emit('exit', 3, null);
    await vi.advanceTimersByTimeAsync(1600);
    spawned[1].child.emit('exit', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(3100);
    expect(spawned).toHaveLength(3);
    expect(failures).toEqual(['the backend process exited with code 3']);
    supervisor.stop();
  });

  it('reports a spawn error and a launch that could not be prepared as start failures', async () => {
    const failures: string[] = [];
    const supervisor = new BackendSupervisor({ launch: async () => launch, onStartFailure: (reason) => failures.push(reason) });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    spawned[0].child.emit('error', new Error('spawn /bundle/python3 ENOENT'));
    expect(failures).toEqual(['the backend could not be started (/bundle/python3): spawn /bundle/python3 ENOENT']);
    supervisor.stop();

    const prepareFailures: string[] = [];
    const broken = new BackendSupervisor({
      launch: async () => {
        throw new Error('no free port');
      },
      onStartFailure: (reason) => prepareFailures.push(reason),
    });
    broken.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(prepareFailures).toEqual(['the backend launch could not be prepared (no free port)']);
    broken.stop();
  });

  it('does not call a crash after the backend was ready a failure to start', async () => {
    const failures: string[] = [];
    const supervisor = new BackendSupervisor({ launch: async () => launch, onStartFailure: (reason) => failures.push(reason) });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    supervisor.noteReady();
    spawned[0].child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(1600);
    expect(failures).toEqual([]);
    expect(spawned).toHaveLength(2);
    supervisor.stop();
  });

  it('backs off between restarts of a backend that never becomes ready, and starts over once it is', async () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(restartDelayMs)).toEqual([1500, 3000, 6000, 12000, 24000, 30000, 30000]);
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    spawned[0].child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(1499);
    expect(spawned).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawned).toHaveLength(2);
    spawned[1].child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(2999);
    expect(spawned).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawned).toHaveLength(3);
    supervisor.noteReady();
    spawned[2].child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(1500);
    expect(spawned).toHaveLength(4);
    supervisor.stop();
  });

  it('restart ends the running backend with SIGTERM and launches a new one without calling it a failure', async () => {
    const failures: string[] = [];
    const supervisor = new BackendSupervisor({ launch: async () => launch, onStartFailure: (reason) => failures.push(reason) });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    supervisor.noteReady();
    exitsOn(0, 'SIGTERM');
    await supervisor.restart();
    await vi.advanceTimersByTimeAsync(5000);
    expect(spawned[0].child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(spawned).toHaveLength(2);
    expect(failures).toEqual([]);
    supervisor.stop();
  });

  it('restart kills a backend that ignores SIGTERM', async () => {
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    exitsOn(0, 'SIGKILL');
    const restarting = supervisor.restart();
    await vi.advanceTimersByTimeAsync(5000);
    await restarting;
    expect(spawned[0].child.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(spawned).toHaveLength(2);
    supervisor.stop();
  });

  it('restart starts exactly one backend when an automatic restart was already waiting', async () => {
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    spawned[0].child.emit('exit', 1, null);
    await supervisor.restart();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(spawned).toHaveLength(2);
    supervisor.stop();
  });

  it('restart does nothing once the host is quitting', async () => {
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    supervisor.expectExit();
    await supervisor.restart();
    expect(spawned).toHaveLength(1);
    expect(supervisor.isStopping).toBe(true);
  });

  it('stop cancels a restart that was waiting', async () => {
    const supervisor = new BackendSupervisor({ launch: async () => launch });
    supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    spawned[0].child.emit('exit', 1, null);
    supervisor.stop();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(spawned).toHaveLength(1);
  });
});
