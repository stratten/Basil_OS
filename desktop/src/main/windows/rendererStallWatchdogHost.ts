import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { resolveBasilHome } from '../platformPaths';
import { SAMPLE_BINARY, captureRendererStall, type PageSnapshot, type ProcessSnapshot } from './rendererStallCapture';
import { RendererStallWatchdog, type ProbeKind, type WatchedPage } from './rendererStallWatchdog';
import type { WindowManager } from './windowManager';

const FRAME_PROBE_SCRIPT = 'new Promise((resolve) => requestAnimationFrame(() => resolve(0)))';
const SCRIPT_PROBE_SCRIPT = '0';

function runSample(pid: number, seconds: number, file: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(SAMPLE_BINARY, [String(pid), String(seconds), '-file', file], { timeout: (seconds + 30) * 1000 }, (error) => resolve(!error));
  });
}

/** Every open window's page and every embedded view's page that is loaded and has a renderer process. */
function watchedPages(windowManager: WindowManager): WatchedPage[] {
  const pages: WatchedPage[] = [];
  for (const id of [...windowManager.listOpenWindowIds(), ...windowManager.listEmbeddedViewIds()]) {
    const contents = windowManager.webContentsFor(id);
    if (!contents || contents.isDestroyed() || contents.isLoading()) continue;
    const osProcessId = contents.getOSProcessId();
    if (!osProcessId) continue;
    pages.push({
      id,
      osProcessId,
      framesExpected: windowManager.contentScreenBoundsFor(id) !== null,
      probe: async (kind: ProbeKind) => {
        await contents.executeJavaScript(kind === 'frame' ? FRAME_PROBE_SCRIPT : SCRIPT_PROBE_SCRIPT);
      },
    });
  }
  return pages;
}

/**
 * Starts the renderer stall watchdog and returns a function that stops it. It is macOS only, because it relies on `/usr/bin/sample`, and it writes under `<Basil home>/diagnostics/ui-stalls`, next to the backend's own stall samples.
 */
export function startRendererStallWatchdog(windowManager: WindowManager): () => void {
  if (process.platform !== 'darwin') return () => undefined;
  const log = (message: string) => console.warn(`[BasilDesktop] UI stall watchdog: ${message}`);
  const snapshotPages = (): PageSnapshot[] => watchedPages(windowManager).map(({ id, osProcessId, framesExpected }) => ({ id, osProcessId, framesExpected }));
  const snapshotProcesses = (): ProcessSnapshot[] =>
    app.getAppMetrics().map((metric) => ({
      pid: metric.pid,
      type: metric.type,
      name: metric.name,
      cpuPercent: metric.cpu.percentCPUUsage,
      workingSetKilobytes: metric.memory.workingSetSize,
    }));
  const watchdog = new RendererStallWatchdog({
    pages: () => watchedPages(windowManager),
    monotonicSeconds: () => performance.now() / 1000,
    onStall: (report) =>
      void captureRendererStall(report, {
        diagnosticsDir: path.join(resolveBasilHome(), 'diagnostics'),
        now: () => new Date(),
        mainProcessId: process.pid,
        pages: snapshotPages,
        processes: snapshotProcesses,
        makeDirectory: async (directory) => {
          await fs.mkdir(directory, { recursive: true });
        },
        writeFile: (file, contents) => fs.writeFile(file, contents, 'utf8'),
        runSample,
        log,
      }).catch((error: unknown) => log(`capture failed: ${error instanceof Error ? error.message : String(error)}`)),
    log,
  });
  watchdog.start();
  return () => watchdog.stop();
}
