import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import type { BackendLaunch } from './backendLaunchPlan';
import { openBackendRunLog, type BackendRunLog } from './backendRunLog';
import { parseStartupProgress, type BackendStartupProgress } from './backendStartupProgress';
import {
  resolveBackendCredentialsPath,
  resolveServerPortPath,
  resolveStartupProgressPath,
} from '../platformPaths';

export interface BackendCredentials {
  host_token: string;
  webview_token: string;
  pid?: number;
}

export interface BackendSupervisorConfig {
  /** What to run, asked for at every launch, so a restart can pick a new port. See `planBackendLaunch`. */
  launch: () => Promise<BackendLaunch>;
  /** Where the backend's port is recorded; a record left by an earlier run is removed before each launch so the host never reads a stale port. */
  portFilePath?: () => string;
  /** The folder that holds `backend.log` and the per-launch logs; the backend's output is kept there when it is given. */
  logsDir?: () => string;
  /** Called when the backend cannot be started or its log cannot be kept. */
  onProblem?: (message: string) => void;
  /** Ends a backend an earlier run left behind. It runs before every launch, once the launch is known, so two backends never share one data folder. */
  sweepLeftovers?: (launch: BackendLaunch) => Promise<void>;
  /** Called once when a backend ends or cannot be launched before it ever became ready, with a sentence for the person such as "the backend process exited with code 1". It is not called again until the backend has been ready or was restarted by the host. */
  onStartFailure?: (reason: string) => void;
}

/** The first automatic restart waits this long, and each consecutive one before the backend is ready waits twice as long as the last, up to the cap. */
export const RESTART_BASE_DELAY_MS = 1_500;
export const RESTART_MAX_DELAY_MS = 30_000;
/** How long a backend gets to exit after SIGTERM before it is killed. */
const TERMINATE_GRACE_MS = 5_000;
const KILL_WAIT_MS = 2_000;

export function restartDelayMs(consecutiveFailures: number): number {
  return Math.min(RESTART_BASE_DELAY_MS * 2 ** Math.max(0, consecutiveFailures), RESTART_MAX_DELAY_MS);
}

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal) return `the backend process was ended by signal ${signal}`;
  return `the backend process exited with code ${code ?? 'unknown'}`;
}

/**
 * Supervises the local Python/FastAPI backend across macOS, Windows, and Linux.
 * Reads backend_credentials.json (separating host_token vs webview_token), server_port,
 * and startup_progress.txt, and restarts cleanly if the backend exits unexpectedly.
 */
export class BackendSupervisor {
  private child: ChildProcess | null = null;
  private stopping = false;
  private credentials: BackendCredentials | null = null;
  private port = '8000';
  private launchedAtMs = 0;
  /** The modified time of the credentials file the cached tokens were read from, so a backend that rotates them again is noticed. */
  private credentialsReadMtimeMs = 0;
  private spawning = false;
  private restarting = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private consecutiveFailures = 0;
  private startFailureReported = false;
  private currentLaunch: { ready: boolean } | null = null;

  constructor(private readonly config: BackendSupervisorConfig) {}

  start(): void {
    this.stopping = false;
    void this.spawnBackend();
  }

  /** True once the host is quitting or the backend has been told to exit, so nothing should probe it or expect it to stay up. */
  get isStopping(): boolean {
    return this.stopping;
  }

  /** The host reached the backend (its WebSocket connected), so the current launch started. A later exit is a crash and not a failure to start, and the restart delay begins again. */
  noteReady(): void {
    if (this.currentLaunch) this.currentLaunch.ready = true;
    this.consecutiveFailures = 0;
    this.startFailureReported = false;
  }

  /**
   * Ends the backend, including one that no longer answers, and starts a fresh one. Resolves once the new process has been launched, not when it is ready.
   *
   * The old process gets SIGTERM and a few seconds, then SIGKILL. A leftover that outlived it is ended by the sweep before the new launch. A new port is chosen, as at every launch.
   */
  async restart(): Promise<void> {
    if (this.stopping) return;
    this.restarting = true;
    try {
      this.clearRestartTimer();
      await this.terminateChild();
      this.consecutiveFailures = 0;
      this.startFailureReported = false;
      if (this.stopping) return;
      await this.spawnBackend();
    } finally {
      this.restarting = false;
    }
  }

  /** The backend is about to exit on its own request, so it must not be restarted. */
  expectExit(): void {
    this.stopping = true;
  }

  stop(): void {
    this.stopping = true;
    this.clearRestartTimer();
    if (this.child && !this.child.killed) {
      this.child.kill('SIGTERM');
    }
    this.child = null;
  }

  getPort(): string {
    if (process.env.BASIL_PORT && /^\d{2,5}$/.test(process.env.BASIL_PORT.trim())) {
      this.port = process.env.BASIL_PORT.trim();
      return this.port;
    }
    try {
      const text = fs.readFileSync(resolveServerPortPath(), 'utf-8').trim();
      if (/^\d{2,5}$/.test(text)) {
        this.port = text;
      }
    } catch {
      // Keep last known port
    }
    return this.port;
  }

  /**
   * The tokens in the credentials file, read again whenever the file has changed since the cached copy was read. Every backend launch rotates them, and a backend this host did not start, such as the one `./dev.sh` restarts, replaces the file without telling the host, so a copy kept for good would be rejected from then on.
   */
  refreshCredentials(): BackendCredentials | null {
    try {
      const credentialsPath = resolveBackendCredentialsPath();
      const mtimeMs = fs.statSync(credentialsPath).mtimeMs;
      // A file older than this host's launch belongs to an earlier backend, whose tokens the new one rejects.
      if (this.launchedAtMs > 0 && mtimeMs < this.launchedAtMs) return this.credentials;
      if (this.credentials && mtimeMs === this.credentialsReadMtimeMs) return this.credentials;
      const raw = JSON.parse(fs.readFileSync(credentialsPath, 'utf-8')) as Partial<BackendCredentials>;
      if (typeof raw.host_token === 'string' && typeof raw.webview_token === 'string') {
        this.credentials = {
          host_token: raw.host_token,
          webview_token: raw.webview_token,
          pid: typeof raw.pid === 'number' ? raw.pid : undefined,
        };
        this.credentialsReadMtimeMs = mtimeMs;
      }
    } catch {
      // Credentials not written yet
    }
    return this.credentials;
  }

  /** Strictly for Electron main process Host WebSocket auth. Never pass to renderers. */
  getHostToken(): string | null {
    return this.refreshCredentials()?.host_token ?? null;
  }

  /** Safe token for sandboxed renderer BrowserWindows. */
  getWebviewToken(): string | null {
    return this.refreshCredentials()?.webview_token ?? null;
  }

  /** The backend's own startup record, or null when it has not written one or it cannot be read. */
  readStartupProgressRecord(): BackendStartupProgress | null {
    try {
      return parseStartupProgress(fs.readFileSync(resolveStartupProgressPath(), 'utf-8'));
    } catch {
      return null;
    }
  }

  readStartupProgress(): string {
    try {
      const raw = fs.readFileSync(resolveStartupProgressPath(), 'utf-8').trim();
      if (!raw) return '';
      if (raw.includes('schema=') || raw.includes('\nphase=')) {
        const fields: Record<string, string> = {};
        for (const line of raw.split(/\r?\n/)) {
          const idx = line.indexOf('=');
          if (idx > 0) {
            fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
          }
        }
        return fields.detail || fields.phase || 'Starting Basil...';
      }
      return raw;
    } catch {
      return '';
    }
  }

  private openRunLog(logsDir: string): BackendRunLog | null {
    try {
      return openBackendRunLog(logsDir);
    } catch (error) {
      this.config.onProblem?.(`The backend's log file could not be created in ${logsDir}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  private async terminateChild(): Promise<void> {
    const child = this.child;
    if (!child) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const timeout = (milliseconds: number) => new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), milliseconds).unref?.());
    child.kill('SIGTERM');
    if ((await Promise.race([exited, timeout(TERMINATE_GRACE_MS)])) === 'timeout') {
      child.kill('SIGKILL');
      await Promise.race([exited, timeout(KILL_WAIT_MS)]);
    }
    if (this.child === child) this.child = null;
  }

  private scheduleRestart(): void {
    if (this.stopping || this.restarting) return;
    this.clearRestartTimer();
    const delay = restartDelayMs(this.consecutiveFailures);
    this.consecutiveFailures += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopping && !this.child) {
        void this.spawnBackend();
      }
    }, delay);
  }

  /** Reports a failure to start once, until the backend has been ready or the host restarted it. */
  private reportStartFailure(launch: { ready: boolean } | null, reason: string): void {
    this.config.onProblem?.(`The backend did not start: ${reason}`);
    if (launch?.ready || this.startFailureReported || this.stopping || this.restarting) return;
    this.startFailureReported = true;
    this.config.onStartFailure?.(reason);
  }

  private async spawnBackend(): Promise<void> {
    // A launch in progress, or a backend already running, is never joined by a second one.
    if (this.spawning || this.child) return;
    this.spawning = true;
    try {
      await this.launchBackend();
    } finally {
      this.spawning = false;
    }
  }

  private async launchBackend(): Promise<void> {
    let launch: BackendLaunch;
    try {
      launch = await this.config.launch();
    } catch (error) {
      const reason = `the backend launch could not be prepared (${error instanceof Error ? error.message : String(error)})`;
      this.reportStartFailure(null, reason);
      this.scheduleRestart();
      return;
    }
    try {
      await this.config.sweepLeftovers?.(launch);
    } catch (error) {
      this.config.onProblem?.(`The sweep for a leftover backend failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    // Stopped while the launch was being prepared.
    if (this.stopping) return;
    const portFilePath = this.config.portFilePath?.();
    if (portFilePath) {
      fs.rmSync(portFilePath, { force: true });
    }
    const launchState = { ready: false };
    this.currentLaunch = launchState;
    // Every launch rotates the credentials, so the ones read for the last backend are no longer good, and the file on disk is the last backend's until the new one rewrites it.
    this.credentials = null;
    this.credentialsReadMtimeMs = 0;
    this.launchedAtMs = Date.now();
    const child = spawn(launch.pythonExecutable, launch.backendEntryArgs, {
      cwd: launch.workingDirectory,
      env: launch.environment,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    // The child's output is the backend's log. It is always drained, because a full pipe would stall the backend, and it is kept in this launch's own file when a log folder is configured.
    const logsDir = this.config.logsDir?.();
    const runLog = logsDir ? this.openRunLog(logsDir) : null;
    if (runLog) {
      child.stdout?.pipe(runLog.stream, { end: false });
      child.stderr?.pipe(runLog.stream, { end: false });
      child.once('close', () => runLog.stream.end());
    } else {
      child.stdout?.resume();
      child.stderr?.resume();
    }
    // A missing interpreter reports here and never reaches 'exit', and an unhandled 'error' event would end the host.
    child.on('error', (error) => {
      this.reportStartFailure(launchState, `the backend could not be started (${launch.pythonExecutable}): ${error.message}`);
      runLog?.stream.end(`The backend could not be started (${launch.pythonExecutable}): ${error.message}\n`);
      if (this.child === child) {
        this.child = null;
      }
      this.scheduleRestart();
    });
    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      // Ended on purpose: by the host quitting, by `expectExit`, or by `restart`, which launches the next one itself.
      if (this.stopping || this.restarting) return;
      this.reportStartFailure(launchState, describeExit(code, signal));
      this.scheduleRestart();
    });
  }
}
