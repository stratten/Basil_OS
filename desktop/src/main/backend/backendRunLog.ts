import fs from 'node:fs';
import path from 'node:path';

export interface BackendRunLog {
  /** The file this launch's output goes to. */
  filePath: string;
  stream: fs.WriteStream;
}

function stamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/**
 * Opens this launch's own backend log, `logs/backend/backend_<YYYYMMDD_HHMMSS>.log`, and points `logs/backend.log` at it, as the Swift app's `start_backend.sh` does.
 *
 * The problem report and the backend's diagnostics route read `logs/backend.log` by name, so that name keeps working and always leads to the newest launch. An earlier build wrote every launch into `backend.log` itself: a file with content is kept in the runs folder, and an empty one is removed so the link can take its name. The link is relative, so it stays valid when the app is moved. A platform that cannot make links (Windows without the privilege) simply goes without one.
 */
export function openBackendRunLog(logsDir: string, now: Date = new Date()): BackendRunLog {
  const runsDir = path.join(logsDir, 'backend');
  fs.mkdirSync(runsDir, { recursive: true });
  const runStamp = stamp(now);
  const filePath = path.join(runsDir, `backend_${runStamp}.log`);
  fs.closeSync(fs.openSync(filePath, 'a'));

  const link = path.join(logsDir, 'backend.log');
  try {
    const existing = fs.lstatSync(link, { throwIfNoEntry: false });
    if (existing && !existing.isSymbolicLink()) {
      if (existing.size > 0) {
        fs.renameSync(link, path.join(runsDir, `backend_before_per_run_logs_${runStamp}.log`));
      } else {
        fs.rmSync(link, { force: true });
      }
    }
    // A link that is already there points at an older launch and is replaced. A file that could not be moved throws first, so it is never replaced.
    fs.rmSync(link, { force: true });
    fs.symlinkSync(path.join('backend', path.basename(filePath)), link);
  } catch {
    // The per-run file is still written; only the stable name is missing.
  }

  return { filePath, stream: fs.createWriteStream(filePath, { flags: 'a' }) };
}
