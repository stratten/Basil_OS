import { execFile } from 'node:child_process';

export interface SweepProcessOps {
  /** The pids whose command line matches the extended regular expression `pattern`. */
  findByCommandLine(pattern: string): Promise<number[]>;
  isAlive(pid: number): boolean;
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  sleep(milliseconds: number): Promise<void>;
}

export interface SweepOptions {
  /** The bundle's own interpreter, which is the first word of the command line of every backend this bundle starts. */
  pythonExecutable: string;
  /** The module the backend is started with. */
  entryModule: string;
  /** Pids that must never be signaled, such as this host's own process and its parent. */
  protectedPids: number[];
  ops: SweepProcessOps;
  /** How long a process gets to exit after SIGTERM before it is killed. */
  graceMilliseconds?: number;
  log?: (message: string) => void;
}

function escapeForExtendedRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Ends a backend that an earlier run of this app left behind, such as one a force quit or a crash orphaned. Port of the sweep in `start_backend.sh`.
 *
 * The match is this bundle's own interpreter followed by the entry module, so it cannot match another app, a development backend started from a checkout, or an unrelated Python process. An orphan keeps the same data folder open, so leaving it running while a new backend starts would put two writers on one set of databases. The process gets SIGTERM and one second to exit, then SIGKILL.
 *
 * Returns the pids it signaled.
 */
export async function sweepLeftoverBackends(options: SweepOptions): Promise<number[]> {
  const { ops } = options;
  const pattern = `${escapeForExtendedRegex(options.pythonExecutable)} -m ${escapeForExtendedRegex(options.entryModule)}( |$)`;
  const protectedPids = new Set(options.protectedPids);
  let candidates: number[];
  try {
    candidates = (await ops.findByCommandLine(pattern)).filter((pid) => Number.isInteger(pid) && pid > 0 && !protectedPids.has(pid));
  } catch (error) {
    options.log?.(`The sweep for a leftover backend could not list processes: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
  const signaled: number[] = [];
  for (const pid of candidates) {
    if (!ops.isAlive(pid)) continue;
    options.log?.(`Ending a leftover backend process from this bundle (pid ${pid}).`);
    try {
      ops.signal(pid, 'SIGTERM');
      signaled.push(pid);
    } catch {
      // It exited between the check and the signal.
    }
  }
  if (signaled.length === 0) return signaled;
  const deadline = options.graceMilliseconds ?? 1_000;
  const step = Math.min(100, deadline);
  for (let waited = 0; waited < deadline && signaled.some((pid) => ops.isAlive(pid)); waited += step) {
    await ops.sleep(step);
  }
  for (const pid of signaled) {
    if (!ops.isAlive(pid)) continue;
    try {
      ops.signal(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  return signaled;
}

/** The real process operations, through `pgrep` and signals. Only macOS and Linux have `pgrep`; elsewhere nothing is found. */
export const systemProcessOps: SweepProcessOps = {
  findByCommandLine: (pattern) =>
    new Promise((resolve, reject) => {
      if (process.platform === 'win32') {
        resolve([]);
        return;
      }
      execFile('pgrep', ['-f', '--', pattern], { timeout: 5_000 }, (error, stdout) => {
        // pgrep exits 1 when nothing matches.
        if (error && (error as { code?: unknown }).code !== 1) {
          reject(error);
          return;
        }
        resolve(
          String(stdout)
            .split('\n')
            .map((line) => Number.parseInt(line.trim(), 10))
            .filter((pid) => Number.isInteger(pid)),
        );
      });
    }),
  isAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      // ESRCH means it is gone, and EPERM means it belongs to someone else, which is not a leftover of this app.
      return false;
    }
  },
  signal: (pid, signal) => {
    process.kill(pid, signal);
  },
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};
