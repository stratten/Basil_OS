/** What a probe asks of a page. 'script' resolves once the page's main thread has run a script, so it stalls when that thread is blocked. 'frame' resolves on the page's next animation frame, so it also stalls when the page is not producing frames although its thread is free. */
export type ProbeKind = 'script' | 'frame';

export const PROBE_KINDS: readonly ProbeKind[] = ['script', 'frame'];

/** One page the watchdog probes: a window's page or an embedded view's page. */
export interface WatchedPage {
  /** Stable for the page's life: the window or embedded-view id. */
  id: string;
  osProcessId: number;
  /** False while the page is hidden or off screen, when Chromium stops producing its frames on purpose, so a 'frame' probe is not started for it. */
  framesExpected: boolean;
  /** Resolves when the probe was answered and rejects when the page went away; either one ends the probe. */
  probe: (kind: ProbeKind) => Promise<void>;
}

export interface StallReport {
  pageId: string;
  kind: ProbeKind;
  /** How long the probe had gone unanswered when it was reported. */
  stalledSeconds: number;
}

export interface StallWatchdogDeps {
  pages: () => WatchedPage[];
  /** Seconds on a clock that does not advance while the Mac sleeps, so waking from sleep is not counted as a stall. */
  monotonicSeconds: () => number;
  /** Called for a stall that is worth capturing: at most once per cooldown and at most `maxCaptures` times in total. */
  onStall: (report: StallReport) => void;
  log: (message: string) => void;
}

export interface StallWatchdogOptions {
  intervalSeconds?: number;
  stallAfterSeconds?: number;
  cooldownSeconds?: number;
  maxCaptures?: number;
}

export const DEFAULT_INTERVAL_SECONDS = 1;
export const DEFAULT_STALL_AFTER_SECONDS = 3;
export const DEFAULT_COOLDOWN_SECONDS = 60;
export const DEFAULT_MAX_CAPTURES = 12;

interface InFlightProbe {
  startedAt: number;
  reported: boolean;
}

/**
 * Probes every page once a second and reports a probe that has gone unanswered for three seconds.
 *
 * The GPU-process error "Attempt to read from an uninitialized SharedImage" is written to the terminal while a window's buffer is being presented before the page has painted into it, and the only evidence of what the page was doing at the time is a native stack. A report asks the caller for that capture.
 *
 * A report is a signal and not a verdict. A 'frame' probe also stalls for a window that is visible but covered by another, so the caller records which kind stalled and whether frames were expected. The watchdog runs inside the host's main process, so it cannot see a stall of that process itself; the capture includes a sample of it for that reason.
 */
export class RendererStallWatchdog {
  private readonly inFlight = new Map<string, InFlightProbe>();
  private readonly intervalSeconds: number;
  private readonly stallAfterSeconds: number;
  private readonly cooldownSeconds: number;
  private readonly maxCaptures: number;
  private timer: NodeJS.Timeout | null = null;
  private lastCaptureAt: number | null = null;
  private captures = 0;

  constructor(
    private readonly deps: StallWatchdogDeps,
    options: StallWatchdogOptions = {},
  ) {
    this.intervalSeconds = options.intervalSeconds ?? DEFAULT_INTERVAL_SECONDS;
    this.stallAfterSeconds = options.stallAfterSeconds ?? DEFAULT_STALL_AFTER_SECONDS;
    this.cooldownSeconds = options.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS;
    this.maxCaptures = options.maxCaptures ?? DEFAULT_MAX_CAPTURES;
  }

  /** Starts probing; calling it again is harmless. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.intervalSeconds * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.inFlight.clear();
  }

  /** One round: starts the probes that are not in flight, and reports the first one that is overdue. Public so a test can drive it without timers. */
  tick(): void {
    const now = this.deps.monotonicSeconds();
    const wanted = new Set<string>();
    let overdue: StallReport | null = null;
    for (const page of this.deps.pages()) {
      for (const kind of PROBE_KINDS) {
        if (kind === 'frame' && !page.framesExpected) continue;
        const key = `${page.id}|${kind}`;
        wanted.add(key);
        const existing = this.inFlight.get(key);
        if (!existing) {
          this.startProbe(key, page, kind, now);
          continue;
        }
        const stalledSeconds = now - existing.startedAt;
        if (!existing.reported && stalledSeconds >= this.stallAfterSeconds) {
          existing.reported = true;
          this.deps.log(`${kind} probe of ${page.id} (pid ${page.osProcessId}) has gone unanswered for ${stalledSeconds.toFixed(1)}s`);
          overdue ??= { pageId: page.id, kind, stalledSeconds };
        }
      }
    }
    for (const key of this.inFlight.keys()) if (!wanted.has(key)) this.inFlight.delete(key);
    if (overdue && this.captureAllowed(now)) {
      this.lastCaptureAt = now;
      this.captures += 1;
      this.deps.onStall(overdue);
    }
  }

  private startProbe(key: string, page: WatchedPage, kind: ProbeKind, now: number): void {
    const entry: InFlightProbe = { startedAt: now, reported: false };
    this.inFlight.set(key, entry);
    const finish = () => {
      if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
    };
    try {
      page.probe(kind).then(finish, finish);
    } catch {
      finish();
    }
  }

  private captureAllowed(now: number): boolean {
    if (this.captures >= this.maxCaptures) return false;
    return this.lastCaptureAt === null || now - this.lastCaptureAt >= this.cooldownSeconds;
  }
}
