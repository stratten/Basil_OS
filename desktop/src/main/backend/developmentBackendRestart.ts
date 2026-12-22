import { execFile } from 'node:child_process';
import fs from 'node:fs';

export const DEV_BACKEND_SCRIPT_ENV = 'BASIL_DEV_BACKEND_SCRIPT';
export const DEV_SUPERVISOR_PID_ENV = 'BASIL_DEV_SUPERVISOR_PID';

function isExecutableFile(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Port of `DevelopmentBackendRestart`: how the development host restarts a backend that has stopped answering.
 *
 * `./dev.sh` runs the backend itself and starts the host with `BASIL_SKIP_BACKEND_SPAWN=1`, so the host never owns that backend. To make the development host behave like a full build, `./dev.sh` passes the host the path of `scripts/dev-backend.sh`, which also made the first start, in `BASIL_DEV_BACKEND_SCRIPT`, together with its own pid in `BASIL_DEV_SUPERVISOR_PID`. When the responsiveness monitor decides the backend needs a restart, the host runs that script's `restart` command.
 *
 * The supervisor pid matters because quitting `./dev.sh` with Control-C stops the backend but leaves the host open. Without that check the monitor would start a backend that nothing tracks and nothing stops.
 */
export function developmentRestartScriptPath(env: NodeJS.ProcessEnv = process.env, isExecutable: (path: string) => boolean = isExecutableFile): string | null {
  const value = env[DEV_BACKEND_SCRIPT_ENV]?.trim();
  // An absolute path to an executable file, so a stray or stale variable never turns into a command.
  if (!value || !value.startsWith('/') || !isExecutable(value)) return null;
  return value;
}

/** Whether the `./dev.sh` that started this host is still running. A missing or unreadable pid counts as not running. */
export function developmentSupervisorIsRunning(env: NodeJS.ProcessEnv = process.env, exists: (pid: number) => boolean = processExists): boolean {
  const text = env[DEV_SUPERVISOR_PID_ENV]?.trim();
  if (!text || !/^\d+$/.test(text)) return false;
  const pid = Number.parseInt(text, 10);
  return pid > 1 && exists(pid);
}

export interface RunRestartOptions {
  timeoutMilliseconds?: number;
  log?: (message: string) => void;
  execFileImpl?: typeof execFile;
}

/** Runs `<script> restart` and resolves when it exits 0, which means the new backend answered `/health`. The script stops the old backend by pid file and by port, and kills it if it ignores a polite stop, so a frozen backend does not block the restart. */
export function runDevelopmentRestart(scriptPath: string, options: RunRestartOptions = {}): Promise<void> {
  const run = options.execFileImpl ?? execFile;
  return new Promise((resolve, reject) => {
    run(scriptPath, ['restart'], { timeout: options.timeoutMilliseconds ?? 180_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const output = `${String(stdout ?? '')}${String(stderr ?? '')}`.trim();
      if (output) options.log?.(`Development backend restart output: ${output}`);
      if (error) {
        reject(new Error(`The development backend restart script failed: ${error.message}`));
        return;
      }
      resolve();
    });
  });
}
