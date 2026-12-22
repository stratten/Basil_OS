import { describe, expect, it, vi } from 'vitest';
import { captureRendererStall, sampleTargets, type ProcessSnapshot, type StallCaptureDeps } from './rendererStallCapture';

const processes: ProcessSnapshot[] = [
  { pid: 100, type: 'Browser', cpuPercent: 1, workingSetKilobytes: 1000 },
  { pid: 200, type: 'GPU', name: 'GPU', cpuPercent: 90, workingSetKilobytes: 5000 },
  { pid: 300, type: 'Tab', cpuPercent: 0, workingSetKilobytes: 2000 },
  { pid: 301, type: 'Tab', cpuPercent: 0, workingSetKilobytes: 2000 },
];

describe('sampleTargets', () => {
  it('samples the stalled page, every GPU process and the host, once each', () => {
    expect(sampleTargets(300, [...processes, { pid: 201, type: 'GPU', cpuPercent: 0, workingSetKilobytes: 1 }], 100)).toEqual([
      { pid: 300, role: 'stalled-page' },
      { pid: 200, role: 'gpu' },
      { pid: 201, role: 'gpu' },
      { pid: 100, role: 'main' },
    ]);
  });

  it('skips an unknown page pid and does not repeat a pid that has two roles', () => {
    expect(sampleTargets(0, processes, 100)).toEqual([
      { pid: 200, role: 'gpu' },
      { pid: 100, role: 'main' },
    ]);
    expect(sampleTargets(200, processes, 100)).toEqual([
      { pid: 200, role: 'stalled-page' },
      { pid: 100, role: 'main' },
    ]);
  });
});

function deps(overrides: Partial<StallCaptureDeps> = {}) {
  const written = new Map<string, string>();
  const sampled: Array<{ pid: number; file: string }> = [];
  const logs: string[] = [];
  const value: StallCaptureDeps = {
    diagnosticsDir: '/home/diagnostics',
    now: () => new Date(2026, 11, 17, 19, 5, 41),
    mainProcessId: 100,
    pages: () => [{ id: 'detachedAgentTaskResult:3', osProcessId: 300, framesExpected: true }],
    processes: () => processes,
    makeDirectory: async () => undefined,
    writeFile: async (file, contents) => {
      written.set(file, contents);
    },
    runSample: async (pid, _seconds, file) => {
      sampled.push({ pid, file });
      return true;
    },
    log: (message) => logs.push(message),
    ...overrides,
  };
  return { value, written, sampled, logs };
}

describe('captureRendererStall', () => {
  const report = { pageId: 'detachedAgentTaskResult:3', kind: 'frame' as const, stalledSeconds: 3.2 };

  it('samples the three roles and writes a summary that names the stalled page, its kind and the samples', async () => {
    const { value, written, sampled } = deps();
    const directory = await captureRendererStall(report, value);
    expect(directory).toBe('/home/diagnostics/ui-stalls/20261217-190541-frame-detachedAgentTaskResult_3');
    expect(sampled.map((entry) => entry.pid)).toEqual([300, 200, 100]);
    expect(sampled[0].file).toBe(`${directory}/sample-stalled-page-300.txt`);
    const summary = JSON.parse(written.get(`${directory}/summary.json`) ?? '{}');
    expect(summary.report).toEqual(report);
    expect(summary.pages).toEqual([{ id: 'detachedAgentTaskResult:3', osProcessId: 300, framesExpected: true }]);
    expect(summary.processes).toHaveLength(4);
    expect(summary.samples).toEqual([
      { role: 'stalled-page', pid: 300, file: 'sample-stalled-page-300.txt', ok: true },
      { role: 'gpu', pid: 200, file: 'sample-gpu-200.txt', ok: true },
      { role: 'main', pid: 100, file: 'sample-main-100.txt', ok: true },
    ]);
  });

  it('starts every sample before waiting for any, so they describe the same moment', async () => {
    const started: number[] = [];
    const releases: Array<() => void> = [];
    const { value } = deps({
      runSample: (pid) =>
        new Promise<boolean>((resolve) => {
          started.push(pid);
          releases.push(() => resolve(true));
        }),
    });
    const capture = captureRendererStall(report, value);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([300, 200, 100]);
    releases.forEach((release) => release());
    await capture;
  });

  it('records a failed sample and still writes the summary', async () => {
    const { value, written } = deps({ runSample: async (pid) => pid !== 200 });
    const directory = await captureRendererStall(report, value);
    const summary = JSON.parse(written.get(`${directory}/summary.json`) ?? '{}');
    expect(summary.samples.map((entry: { ok: boolean }) => entry.ok)).toEqual([true, false, true]);
  });

  it('gives up quietly when the folder cannot be created', async () => {
    const { value, sampled, logs } = deps({
      makeDirectory: async () => {
        throw new Error('read-only');
      },
    });
    expect(await captureRendererStall(report, value)).toBeNull();
    expect(sampled).toEqual([]);
    expect(logs.join('\n')).toContain('read-only');
  });

  it('logs and carries on when the summary cannot be written', async () => {
    const log = vi.fn();
    const { value } = deps({
      writeFile: async () => {
        throw new Error('disk full');
      },
      log,
    });
    await expect(captureRendererStall(report, value)).resolves.toContain('ui-stalls');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });

  it('keeps a page id with unusual characters out of the folder name', async () => {
    const { value } = deps();
    const directory = await captureRendererStall({ ...report, pageId: '../x y/z' }, value);
    expect(directory).toBe('/home/diagnostics/ui-stalls/20261217-190541-frame-.._x_y_z');
  });
});
