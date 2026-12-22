import { describe, expect, it, vi } from 'vitest';
import { RendererStallWatchdog, type ProbeKind, type StallReport, type WatchedPage } from './rendererStallWatchdog';

interface FakePage extends WatchedPage {
  answer: (kind: ProbeKind) => void;
  pending: (kind: ProbeKind) => boolean;
  started: ProbeKind[];
}

function fakePage(id: string, framesExpected = true): FakePage {
  const resolvers = new Map<ProbeKind, () => void>();
  const started: ProbeKind[] = [];
  return {
    id,
    osProcessId: 4242,
    framesExpected,
    started,
    probe: (kind) =>
      new Promise<void>((resolve) => {
        started.push(kind);
        resolvers.set(kind, resolve);
      }),
    answer: (kind) => {
      resolvers.get(kind)?.();
      resolvers.delete(kind);
    },
    pending: (kind) => resolvers.has(kind),
  };
}

function harness(pages: FakePage[], options = {}) {
  let now = 100;
  const reports: StallReport[] = [];
  const logs: string[] = [];
  const watchdog = new RendererStallWatchdog(
    { pages: () => pages, monotonicSeconds: () => now, onStall: (report) => reports.push(report), log: (message) => logs.push(message) },
    options,
  );
  return {
    watchdog,
    reports,
    logs,
    advance: (seconds: number) => {
      now += seconds;
    },
  };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('RendererStallWatchdog', () => {
  it('starts a script probe and a frame probe for a visible page and reports nothing while both are answered', async () => {
    const page = fakePage('basilBoard');
    const { watchdog, reports, advance } = harness([page]);
    watchdog.tick();
    expect(page.started).toEqual(['script', 'frame']);
    page.answer('script');
    page.answer('frame');
    await settle();
    advance(10);
    watchdog.tick();
    expect(reports).toEqual([]);
    expect(page.started).toEqual(['script', 'frame', 'script', 'frame']);
  });

  it('reports a probe that has gone unanswered for three seconds, once, and names the kind', () => {
    const page = fakePage('detachedAgentTaskResult:3');
    const { watchdog, reports, advance } = harness([page]);
    watchdog.tick();
    advance(2.9);
    watchdog.tick();
    expect(reports).toEqual([]);
    advance(0.2);
    watchdog.tick();
    expect(reports).toHaveLength(1);
    expect(reports[0].pageId).toBe('detachedAgentTaskResult:3');
    expect(reports[0].kind).toBe('script');
    expect(reports[0].stalledSeconds).toBeCloseTo(3.1, 5);
    advance(5);
    watchdog.tick();
    expect(reports).toHaveLength(1);
  });

  it('does not probe frames for a hidden page, and a hidden page cannot stall on frames', () => {
    const page = fakePage('hiddenWindow', false);
    const { watchdog, advance } = harness([page]);
    watchdog.tick();
    expect(page.started).toEqual(['script']);
    page.answer('script');
    advance(30);
    watchdog.tick();
    expect(page.started.filter((kind) => kind === 'frame')).toEqual([]);
  });

  it('forgets a frame probe when its page becomes hidden, so a window hidden mid-probe is not reported', async () => {
    const page = fakePage('basilBoard');
    const { watchdog, reports, advance } = harness([page]);
    watchdog.tick();
    page.answer('script');
    await settle();
    page.framesExpected = false;
    advance(10);
    watchdog.tick();
    expect(reports).toEqual([]);
  });

  it('drops probes for a page that went away', () => {
    const page = fakePage('closedWindow');
    const pages = [page];
    const { watchdog, reports, advance } = harness(pages);
    watchdog.tick();
    pages.length = 0;
    advance(10);
    watchdog.tick();
    expect(reports).toEqual([]);
  });

  it('treats a rejected probe as finished and starts a new one next round', async () => {
    const rejecting: WatchedPage = { id: 'navigating', osProcessId: 1, framesExpected: false, probe: () => Promise.reject(new Error('gone')) };
    const starts = vi.spyOn(rejecting, 'probe');
    const { watchdog, reports, advance } = harness([rejecting as FakePage]);
    watchdog.tick();
    await settle();
    advance(10);
    watchdog.tick();
    expect(starts).toHaveBeenCalledTimes(2);
    expect(reports).toEqual([]);
  });

  it('survives a probe that throws as it is started', () => {
    const throwing: WatchedPage = {
      id: 'throws',
      osProcessId: 1,
      framesExpected: false,
      probe: () => {
        throw new Error('destroyed');
      },
    };
    const { watchdog, reports } = harness([throwing as FakePage]);
    expect(() => watchdog.tick()).not.toThrow();
    expect(reports).toEqual([]);
  });

  it('asks for at most one capture per cooldown, and rations the total', () => {
    const page = fakePage('basilBoard');
    const { watchdog, reports, advance } = harness([page], { cooldownSeconds: 60, maxCaptures: 2 });
    watchdog.tick();
    advance(3);
    watchdog.tick();
    expect(reports).toHaveLength(1);
    page.answer('script');
    page.answer('frame');
    return settle().then(() => {
      watchdog.tick();
      advance(3);
      watchdog.tick();
      expect(reports).toHaveLength(1);
      page.answer('script');
      page.answer('frame');
      return settle().then(() => {
        advance(60);
        watchdog.tick();
        advance(3);
        watchdog.tick();
        expect(reports).toHaveLength(2);
        page.answer('script');
        page.answer('frame');
        return settle().then(() => {
          advance(120);
          watchdog.tick();
          advance(3);
          watchdog.tick();
          expect(reports).toHaveLength(2);
        });
      });
    });
  });

  it('logs every overdue probe even when the capture is held back by the cooldown', () => {
    const page = fakePage('basilBoard');
    const { watchdog, logs, advance } = harness([page], { cooldownSeconds: 600 });
    watchdog.tick();
    advance(3);
    watchdog.tick();
    expect(logs.filter((line) => line.includes('unanswered'))).toHaveLength(2);
  });
});
