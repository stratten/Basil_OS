import { BackendResponsivenessTracker } from './backendResponsiveness';

export const PROBE_INTERVAL_SECONDS = 5;
export const OFFER_AFTER_SECONDS = 15;
export const RESTART_AFTER_SECONDS = 60;
export const REOFFER_AFTER_SECONDS = 300;

export type RestartOfferChoice = 'restart' | 'wait';

export interface RestartOffer {
  unresponsiveSeconds: number;
  /** Whether Basil will restart the backend by itself if it is still silent after the restart threshold. */
  automaticRestartFollows: boolean;
}

export interface ResponsivenessMonitorDeps {
  /** True when `/health` answered 200 within the probe timeout. */
  probe: () => Promise<boolean>;
  /** Seconds on a clock that does not advance while the Mac sleeps, so waking from sleep is not counted as time the backend was unresponsive. */
  monotonicSeconds: () => number;
  /** True once the host is quitting, which stops the backend on purpose. */
  isShuttingDown: () => boolean;
  /** Stops the stuck backend and starts a fresh one. */
  restartBackend: () => Promise<void>;
  /** Resolves when the new backend answers, or when waiting for it has been given up on, so the next probes do not count its start-up as silence. */
  waitForBackend: () => Promise<void>;
  /** Asks whether to restart now. `signal` aborts when the backend answered again or the automatic restart is due, and a presenter that cannot close its dialog may ignore it. */
  offerRestart: (offer: RestartOffer, signal: AbortSignal) => Promise<RestartOfferChoice>;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  log: (message: string) => void;
}

function abortableSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, milliseconds);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Port of `BackendResponsivenessMonitor`: watches the backend the host launched. When it stops answering it offers a restart after 15 seconds, and if it is still not answering after a minute it restarts it without asking.
 *
 * The backend heartbeat banner in the web views says the service is not responding, but a backend that is frozen for good never recovers. Nothing legitimate keeps the backend from answering a health check for a minute, so a minute of silence means something has gone wrong, and waiting longer only loses work. This monitor probes `/health` from the main process, which is independent of the web views and of the backend's own watchdog. Live recordings reconnect on their own afterward and replay the audio the new process has not recorded yet.
 *
 * Automatic restarts are rationed by `BackendResponsivenessTracker`, so a backend that crashes as soon as it starts is not restarted forever; after the allowance is used up the monitor only offers.
 *
 * It runs only when the host owns the backend. A host started with `BASIL_SKIP_BACKEND_SPAWN=1`, such as `./dev.sh`, and every validation launch, never starts it.
 */
export class BackendResponsivenessMonitor {
  private readonly tracker = new BackendResponsivenessTracker({
    offerAfterSeconds: OFFER_AFTER_SECONDS,
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    reofferAfterSeconds: REOFFER_AFTER_SECONDS,
  });
  private running = false;
  private handling = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: ResponsivenessMonitorDeps,
    private readonly probeIntervalSeconds = PROBE_INTERVAL_SECONDS,
  ) {}

  /** Starts probing; calling it again is harmless. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleNext(): void {
    this.timer = setTimeout(() => {
      void this.probeOnce()
        .catch((error: unknown) => this.deps.log(`The backend responsiveness check failed: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => {
          if (this.running) this.scheduleNext();
        });
    }, this.probeIntervalSeconds * 1000);
    this.timer.unref?.();
  }

  /** One probe and whatever it calls for. The probing loop calls it every few seconds, and tests call it directly. */
  async probeOnce(): Promise<void> {
    if (this.deps.isShuttingDown() || this.handling) return;
    const isHealthy = await this.deps.probe();
    if (this.deps.isShuttingDown() || this.handling) return;
    const event = this.tracker.record(isHealthy, this.deps.monotonicSeconds());
    if (!event) return;
    switch (event.kind) {
      case 'offerRestart':
        await this.offerRestart(event.unresponsiveSeconds);
        break;
      case 'restartAutomatically':
        await this.handle(async () => {
          this.deps.log(`The backend has not answered /health for ${Math.round(event.unresponsiveSeconds)} seconds.`);
          await this.restartAfterRecheck(`automatically after ${Math.round(event.unresponsiveSeconds)} seconds without an answer`);
        });
        break;
      case 'recoveredAfterOffer':
        this.deps.log('The backend answered again after a restart offer was shown.');
        break;
    }
  }

  private async handle(work: () => Promise<void>): Promise<void> {
    this.handling = true;
    try {
      await work();
    } finally {
      this.handling = false;
    }
  }

  private async offerRestart(unresponsiveSeconds: number): Promise<void> {
    await this.handle(async () => {
      this.deps.log(`The backend has not answered /health for ${Math.round(unresponsiveSeconds)} seconds; offering a restart.`);
      const automaticRestartFollows = this.tracker.automaticRestartIsAllowed(this.deps.monotonicSeconds());
      const controller = new AbortController();
      let recovered = false;
      let automaticRestartDue = false;
      // Keep probing while the offer is open, so it closes by itself when the backend recovers or the automatic restart comes due.
      const watcher = this.watchWhileOfferIsOpen(controller, (outcome) => {
        if (outcome === 'recovered') recovered = true;
        else automaticRestartDue = true;
      });
      let choice: RestartOfferChoice = 'wait';
      try {
        choice = await this.deps.offerRestart({ unresponsiveSeconds, automaticRestartFollows }, controller.signal);
      } finally {
        controller.abort();
        await watcher;
      }
      if (recovered) {
        this.deps.log('The backend recovered while the restart offer was open.');
        this.tracker.clearStreak();
        return;
      }
      if (choice === 'restart') await this.restartAfterRecheck("at the person's request");
      else if (automaticRestartDue) await this.restartAfterRecheck('automatically, after the restart offer went unanswered through a minute of silence');
      else this.deps.log('The person chose to keep waiting for the backend.');
    });
  }

  private async watchWhileOfferIsOpen(controller: AbortController, report: (outcome: 'recovered' | 'automaticRestart') => void): Promise<void> {
    const sleep = this.deps.sleep ?? abortableSleep;
    while (!controller.signal.aborted) {
      await sleep(this.probeIntervalSeconds * 1000, controller.signal);
      if (controller.signal.aborted || this.deps.isShuttingDown()) return;
      const isHealthy = await this.deps.probe();
      if (controller.signal.aborted) return;
      const event = this.tracker.record(isHealthy, this.deps.monotonicSeconds());
      if (event?.kind === 'restartAutomatically') {
        report('automaticRestart');
        controller.abort();
      } else if (event?.kind === 'recoveredAfterOffer') {
        report('recovered');
        controller.abort();
      }
    }
  }

  /** The backend may have recovered while the decision was being made, and a needless restart would end real work. */
  private async restartAfterRecheck(reason: string): Promise<void> {
    if (await this.deps.probe()) {
      this.deps.log('The backend recovered before it could be restarted; not restarting it.');
      this.tracker.clearStreak();
      return;
    }
    this.deps.log(`Restarting the unresponsive backend ${reason}.`);
    try {
      await this.deps.restartBackend();
      await this.deps.waitForBackend();
    } catch (error) {
      this.deps.log(`The backend restart failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.tracker.clearStreak();
    }
  }
}
