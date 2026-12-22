/**
 * The host-first init that Swift's `sendInitWithRetry` / `forceInitRetry` perform: some pages acknowledge only after they have been initialized, so the host sends the init as soon as the page loads and repeats it every 250 ms until the page's bridge global exists to take it, the page acknowledges, or the attempts run out.
 */
export interface HostFirstInitDeps {
  /** Calls the page global and resolves true when the global existed and ran. */
  deliver: (windowId: string, globalPath: string, args: unknown[]) => Promise<boolean>;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

interface Attempt {
  generation: number;
  timer: unknown;
}

export const HOST_FIRST_INIT_INTERVAL_MS = 250;
export const HOST_FIRST_INIT_MAX_ATTEMPTS = 40;

export class HostFirstInit {
  private readonly attempts = new Map<string, Attempt>();
  private readonly delivered = new Set<string>();
  /** The generation of each window's latest `start`, so a delivery that resolves after `stop` still counts for the page load it was sent to. */
  private readonly latestGeneration = new Map<string, number>();
  /** Windows with an init call executing in the page right now. */
  private readonly delivering = new Set<string>();
  private generation = 0;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancelTimer: (handle: unknown) => void;

  constructor(private readonly deps: HostFirstInitDeps) {
    this.schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancelTimer = deps.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Starts (or restarts, for a reloaded page) delivering `build()` to `globalPath`. `build` runs on every attempt so each carries the current theme. */
  start(windowId: string, globalPath: string, build: () => unknown[]): void {
    this.stop(windowId);
    this.delivered.delete(windowId);
    const generation = ++this.generation;
    const attempt: Attempt = { generation, timer: null };
    this.attempts.set(windowId, attempt);
    this.latestGeneration.set(windowId, generation);
    const run = (count: number) => {
      if (this.attempts.get(windowId)?.generation !== generation) return;
      this.delivering.add(windowId);
      void this.deps.deliver(windowId, globalPath, build()).then((ok) => {
        if (this.latestGeneration.get(windowId) !== generation) return;
        this.delivering.delete(windowId);
        // The page can acknowledge (and `stop` this attempt) before the call that delivered the init has returned here; the init still reached this page load.
        if (ok) {
          if (this.attempts.get(windowId)?.generation === generation) this.attempts.delete(windowId);
          this.delivered.add(windowId);
          return;
        }
        if (this.attempts.get(windowId)?.generation !== generation) return;
        if (count + 1 >= HOST_FIRST_INIT_MAX_ATTEMPTS) {
          this.attempts.delete(windowId);
          return;
        }
        attempt.timer = this.schedule(() => run(count + 1), HOST_FIRST_INIT_INTERVAL_MS);
      });
    };
    run(0);
  }

  /** The page acknowledged; no further attempts. */
  stop(windowId: string): void {
    const attempt = this.attempts.get(windowId);
    if (attempt?.timer) this.cancelTimer(attempt.timer);
    this.attempts.delete(windowId);
  }

  /** True once an init reached this page load, so a later ready message must not send a second one. */
  wasDelivered(windowId: string): boolean {
    return this.delivered.has(windowId);
  }

  /** True when the host has a call to the page's init executing (or reached) for this page load, so a ready message that arrives before that call returns is its acknowledgment rather than a request for another init. */
  hasSentInit(windowId: string): boolean {
    return this.delivered.has(windowId) || this.delivering.has(windowId);
  }

  /** The host sent this page load its init by another route, so a later ready message must not send another. */
  markDelivered(windowId: string): void {
    this.delivered.add(windowId);
  }

  forget(windowId: string): void {
    this.stop(windowId);
    this.delivered.delete(windowId);
    this.delivering.delete(windowId);
    this.latestGeneration.delete(windowId);
  }
}
