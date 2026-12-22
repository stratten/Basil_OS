import path from 'node:path';
import type { StallReport } from './rendererStallWatchdog';

export const SAMPLE_BINARY = '/usr/bin/sample';
export const SAMPLE_SECONDS = 3;

/** The part of Electron's `ProcessMetric` that the summary keeps. */
export interface ProcessSnapshot {
  pid: number;
  /** Electron's process type, for example 'Browser', 'GPU', 'Tab' or 'Utility'. */
  type: string;
  name?: string;
  cpuPercent: number;
  workingSetKilobytes: number;
}

export interface PageSnapshot {
  id: string;
  osProcessId: number;
  framesExpected: boolean;
}

export type SampleRole = 'stalled-page' | 'gpu' | 'main';

export interface SampleTarget {
  pid: number;
  role: SampleRole;
}

export interface StallCaptureDeps {
  /** `~/.basil/diagnostics` or the equivalent under the Basil home; the capture goes in a `ui-stalls` folder inside it. */
  diagnosticsDir: string;
  now: () => Date;
  mainProcessId: number;
  pages: () => PageSnapshot[];
  processes: () => ProcessSnapshot[];
  makeDirectory: (directory: string) => Promise<void>;
  writeFile: (file: string, contents: string) => Promise<void>;
  /** Runs `/usr/bin/sample <pid> <seconds> -file <file>` and resolves when it has finished or failed; it must not reject. */
  runSample: (pid: number, seconds: number, file: string) => Promise<boolean>;
  log: (message: string) => void;
}

function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** The stalled page's renderer, every GPU process, and this process, each once. */
export function sampleTargets(stalledPid: number, processes: ProcessSnapshot[], mainPid: number): SampleTarget[] {
  const targets: SampleTarget[] = [];
  const seen = new Set<number>();
  const add = (pid: number, role: SampleRole) => {
    if (!Number.isInteger(pid) || pid <= 0 || seen.has(pid)) return;
    seen.add(pid);
    targets.push({ pid, role });
  };
  add(stalledPid, 'stalled-page');
  for (const processSnapshot of processes) if (processSnapshot.type === 'GPU') add(processSnapshot.pid, 'gpu');
  add(mainPid, 'main');
  return targets;
}

/**
 * Records what the host looked like when a page stopped answering: a summary of every page and process, and a short native sample of the stalled renderer, the GPU process and the host. The samples run side by side so they describe the same moment. Everything is best effort: a failed write or sample is logged and never thrown, because it runs while the app is already in trouble.
 */
export async function captureRendererStall(report: StallReport, deps: StallCaptureDeps): Promise<string | null> {
  const captured = deps.now();
  const directory = path.join(deps.diagnosticsDir, 'ui-stalls', `${stamp(captured)}-${report.kind}-${report.pageId.replace(/[^A-Za-z0-9_.@-]/g, '_')}`);
  try {
    await deps.makeDirectory(directory);
  } catch (error) {
    deps.log(`The stall capture folder ${directory} could not be created: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  const pages = deps.pages();
  const processes = deps.processes();
  const stalledPid = pages.find((page) => page.id === report.pageId)?.osProcessId ?? 0;
  const targets = sampleTargets(stalledPid, processes, deps.mainProcessId);
  const files = targets.map((target) => ({ ...target, file: path.join(directory, `sample-${target.role}-${target.pid}.txt`) }));
  const results = await Promise.all(files.map((target) => deps.runSample(target.pid, SAMPLE_SECONDS, target.file)));
  const summary = {
    capturedAt: captured.toISOString(),
    report,
    pages,
    processes,
    samples: files.map((target, index) => ({ role: target.role, pid: target.pid, file: path.basename(target.file), ok: results[index] })),
  };
  try {
    await deps.writeFile(path.join(directory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  } catch (error) {
    deps.log(`The stall summary could not be written: ${error instanceof Error ? error.message : String(error)}`);
  }
  deps.log(`UI stall captured in ${directory}`);
  return directory;
}
