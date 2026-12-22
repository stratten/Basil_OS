import { describe, expect, it } from 'vitest';
import { createHealthProbe, waitUntilBackendAnswers } from './backendHealthProbe';
import { BackendResponsivenessMonitor, type RestartOfferChoice, type ResponsivenessMonitorDeps } from './backendResponsivenessMonitor';

interface Harness {
  monitor: BackendResponsivenessMonitor;
  state: { healthy: boolean; shuttingDown: boolean; clock: number };
  restarts: number[];
  offers: Array<{ unresponsiveSeconds: number; automaticRestartFollows: boolean }>;
  logs: string[];
  /** Runs one probe at `clock` seconds with the given health. */
  probeAt: (clock: number, healthy: boolean) => Promise<void>;
  setOfferHandler: (handler: (signal: AbortSignal) => Promise<RestartOfferChoice>) => void;
  /** Makes the probing that runs while an offer is open stop ticking, as when the dialog cannot be probed behind. */
  freezeProbingDuringOffers: () => void;
  waited: () => number;
}

function makeHarness(): Harness {
  const state = { healthy: true, shuttingDown: false, clock: 0 };
  const restarts: number[] = [];
  const offers: Array<{ unresponsiveSeconds: number; automaticRestartFollows: boolean }> = [];
  const logs: string[] = [];
  let waited = 0;
  let offerHandler: (signal: AbortSignal) => Promise<RestartOfferChoice> = async () => 'wait';
  let frozen = false;
  const deps: ResponsivenessMonitorDeps = {
    probe: async () => state.healthy,
    monotonicSeconds: () => state.clock,
    isShuttingDown: () => state.shuttingDown,
    restartBackend: async () => {
      restarts.push(state.clock);
    },
    waitForBackend: async () => {
      waited += 1;
    },
    offerRestart: async (offer, signal) => {
      offers.push(offer);
      return offerHandler(signal);
    },
    sleep: (_milliseconds, signal) =>
      frozen
        ? new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
        : new Promise<void>((resolve) => setTimeout(resolve, 0)),
    log: (message) => logs.push(message),
  };
  const monitor = new BackendResponsivenessMonitor(deps, 5);
  return {
    monitor,
    state,
    restarts,
    offers,
    logs,
    probeAt: async (clock, healthy) => {
      state.clock = clock;
      state.healthy = healthy;
      await monitor.probeOnce();
    },
    setOfferHandler: (handler) => {
      offerHandler = handler;
    },
    freezeProbingDuringOffers: () => {
      frozen = true;
    },
    waited: () => waited,
  };
}

describe('BackendResponsivenessMonitor', () => {
  it('does nothing for a healthy backend', async () => {
    const h = makeHarness();
    for (let t = 0; t <= 300; t += 5) await h.probeAt(t, true);
    expect(h.offers).toEqual([]);
    expect(h.restarts).toEqual([]);
  });

  it('offers a restart after fifteen seconds of silence, and the person can wait', async () => {
    const h = makeHarness();
    await h.probeAt(0, true);
    await h.probeAt(10, false);
    await h.probeAt(25, false);
    expect(h.offers).toEqual([{ unresponsiveSeconds: 15, automaticRestartFollows: true }]);
    expect(h.restarts).toEqual([]);
  });

  it('restarts after the person chooses Restart Now, and waits for the new backend', async () => {
    const h = makeHarness();
    h.setOfferHandler(async () => 'restart');
    await h.probeAt(0, true);
    await h.probeAt(10, false);
    await h.probeAt(25, false);
    expect(h.restarts).toEqual([25]);
    expect(h.waited()).toBe(1);
  });

  it('does not restart when the backend answers between the choice and the restart', async () => {
    const h = makeHarness();
    h.freezeProbingDuringOffers();
    h.setOfferHandler(async () => {
      h.state.healthy = true;
      return 'restart';
    });
    await h.probeAt(0, true);
    await h.probeAt(10, false);
    await h.probeAt(25, false);
    expect(h.restarts).toEqual([]);
    expect(h.logs.some((line) => line.includes('recovered before it could be restarted'))).toBe(true);
  });

  it('restarts without asking after a minute of silence', async () => {
    const h = makeHarness();
    await h.probeAt(0, true);
    await h.probeAt(10, false);
    await h.probeAt(200, false);
    expect(h.offers).toEqual([]);
    expect(h.restarts).toEqual([200]);
  });

  it('closes the offer and restarts when the automatic restart comes due while it is open', async () => {
    const h = makeHarness();
    h.setOfferHandler(async (signal) => {
      // The watcher probes while the offer is open: the backend is still silent a minute in.
      h.state.clock = 70;
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      return 'wait';
    });
    await h.probeAt(0, true);
    await h.probeAt(10, false);
    await h.probeAt(25, false);
    expect(h.restarts).toEqual([70]);
  });

  it('closes the offer and does not restart when the backend answers while it is open', async () => {
    const h = makeHarness();
    h.setOfferHandler(async (signal) => {
      h.state.healthy = true;
      h.state.clock = 40;
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      return 'wait';
    });
    await h.probeAt(0, true);
    await h.probeAt(10, false);
    await h.probeAt(25, false);
    expect(h.restarts).toEqual([]);
    expect(h.logs.some((line) => line.includes('recovered while the restart offer was open'))).toBe(true);
    // A fresh streak starts at the next failure.
    await h.probeAt(100, false);
    await h.probeAt(114, false);
    expect(h.offers).toHaveLength(1);
    await h.probeAt(115, false);
    expect(h.offers).toHaveLength(2);
  });

  it('says in the offer when the automatic restart allowance is used up', async () => {
    const h = makeHarness();
    let now = 0;
    await h.probeAt(now, true);
    for (let round = 0; round < 3; round += 1) {
      await h.probeAt((now += 10), false);
      await h.probeAt((now += 60), false);
      await h.probeAt((now += 10), true);
    }
    expect(h.restarts).toHaveLength(3);
    await h.probeAt((now += 10), false);
    await h.probeAt((now += 15), false);
    expect(h.offers.at(-1)?.automaticRestartFollows).toBe(false);
  });

  it('does not probe or act while the host is quitting', async () => {
    const h = makeHarness();
    await h.probeAt(0, true);
    h.state.shuttingDown = true;
    await h.probeAt(10, false);
    await h.probeAt(300, false);
    expect(h.offers).toEqual([]);
    expect(h.restarts).toEqual([]);
  });

  it('survives a failed restart and logs it', async () => {
    const h = makeHarness();
    // Becomes healthy once so the tracker acts, then silent.
    const state = { healthy: true };
    const monitor = new BackendResponsivenessMonitor(
      {
        probe: async () => state.healthy,
        monotonicSeconds: () => h.state.clock,
        isShuttingDown: () => false,
        restartBackend: async () => {
          throw new Error('spawn failed');
        },
        waitForBackend: async () => {},
        offerRestart: async () => 'wait',
        sleep: async () => {},
        log: (message) => h.logs.push(message),
      },
      5,
    );
    h.state.clock = 0;
    await monitor.probeOnce();
    state.healthy = false;
    h.state.clock = 10;
    await monitor.probeOnce();
    h.state.clock = 100;
    await monitor.probeOnce();
    expect(h.logs.some((line) => line.includes('The backend restart failed: spawn failed'))).toBe(true);
  });
});

describe('createHealthProbe', () => {
  it('is true only for a 200 answer', async () => {
    const ok = createHealthProbe(() => '8123', 100, async () => new Response('{}', { status: 200 }));
    const bad = createHealthProbe(() => '8123', 100, async () => new Response('', { status: 503 }));
    const down = createHealthProbe(() => '8123', 100, async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(await ok()).toBe(true);
    expect(await bad()).toBe(false);
    expect(await down()).toBe(false);
  });

  it('probes the current port each time', async () => {
    const seen: string[] = [];
    let port = '8001';
    const probe = createHealthProbe(() => port, 100, async (input) => {
      seen.push(String(input));
      return new Response('{}', { status: 200 });
    });
    await probe();
    port = '8002';
    await probe();
    expect(seen).toEqual(['http://127.0.0.1:8001/health', 'http://127.0.0.1:8002/health']);
  });
});

describe('waitUntilBackendAnswers', () => {
  it('resolves true as soon as the backend answers', async () => {
    let calls = 0;
    const result = await waitUntilBackendAnswers(async () => ++calls >= 3, { sleep: async () => {}, now: () => 0 });
    expect(result).toBe(true);
    expect(calls).toBe(3);
  });

  it('gives up at the limit', async () => {
    let clock = 0;
    const result = await waitUntilBackendAnswers(async () => false, {
      limitMs: 10_000,
      stepMs: 2_000,
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
    expect(result).toBe(false);
    expect(clock).toBe(10_000);
  });

  it('stops when the host is quitting', async () => {
    let stop = false;
    const result = await waitUntilBackendAnswers(async () => false, {
      sleep: async () => {
        stop = true;
      },
      shouldStop: () => stop,
      now: () => 0,
    });
    expect(result).toBe(false);
  });
});
