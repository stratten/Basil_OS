export type ResponsivenessEvent =
  /** Every probe has failed for the offer threshold or more, and no offer is outstanding or the re-offer interval has passed. */
  | { kind: 'offerRestart'; unresponsiveSeconds: number }
  /** Every probe has failed for the restart threshold or more and the automatic-restart allowance is not used up. The restart is counted against the allowance when this is returned. */
  | { kind: 'restartAutomatically'; unresponsiveSeconds: number }
  /** The backend answered after a restart offer had been made for the streak that just ended. */
  | { kind: 'recoveredAfterOffer' };

export interface ResponsivenessThresholds {
  offerAfterSeconds: number;
  restartAfterSeconds: number;
  reofferAfterSeconds: number;
  maxAutomaticRestarts?: number;
  automaticRestartWindowSeconds?: number;
}

/**
 * Port of `BackendResponsivenessTracker`: the pure state machine behind the responsiveness monitor. It is told the result of each backend health probe and says when the backend has been unresponsive for long enough to offer a restart, and for long enough that Basil should restart it without asking. It owns no clock, timer or network, so a test drives it with explicit times.
 *
 * Probes that fail before the backend has ever answered are ignored, because a backend that is still starting is not a frozen one. A single successful probe clears the streak, so a backend that is merely slow never reaches either step.
 *
 * Automatic restarts are rationed, so a backend that crashes as soon as it starts is not restarted forever: after the allowance is used within the window, the tracker only offers.
 */
export class BackendResponsivenessTracker {
  private readonly offerAfterSeconds: number;
  private readonly restartAfterSeconds: number;
  private readonly reofferAfterSeconds: number;
  private readonly maxAutomaticRestarts: number;
  private readonly automaticRestartWindowSeconds: number;
  private hasBeenHealthy = false;
  private unresponsiveSince: number | null = null;
  private lastOfferAt: number | null = null;
  private automaticRestartTimes: number[] = [];

  constructor(thresholds: ResponsivenessThresholds) {
    this.offerAfterSeconds = thresholds.offerAfterSeconds;
    this.restartAfterSeconds = thresholds.restartAfterSeconds;
    this.reofferAfterSeconds = thresholds.reofferAfterSeconds;
    this.maxAutomaticRestarts = thresholds.maxAutomaticRestarts ?? 3;
    this.automaticRestartWindowSeconds = thresholds.automaticRestartWindowSeconds ?? 600;
  }

  /** Records one probe result taken at monotonic time `now`, in seconds. */
  record(isHealthy: boolean, now: number): ResponsivenessEvent | null {
    if (isHealthy) {
      const hadOffer = this.lastOfferAt !== null;
      this.hasBeenHealthy = true;
      this.unresponsiveSince = null;
      this.lastOfferAt = null;
      return hadOffer ? { kind: 'recoveredAfterOffer' } : null;
    }
    if (!this.hasBeenHealthy) return null;
    if (this.unresponsiveSince === null) {
      this.unresponsiveSince = now;
      return null;
    }
    const streak = now - this.unresponsiveSince;
    if (streak >= this.restartAfterSeconds && this.automaticRestartIsAllowed(now)) {
      this.automaticRestartTimes.push(now);
      return { kind: 'restartAutomatically', unresponsiveSeconds: streak };
    }
    if (streak < this.offerAfterSeconds) return null;
    if (this.lastOfferAt !== null && now - this.lastOfferAt < this.reofferAfterSeconds) return null;
    this.lastOfferAt = now;
    return { kind: 'offerRestart', unresponsiveSeconds: streak };
  }

  /** Whether an automatic restart would be allowed if the streak reached the restart threshold at `now`. */
  automaticRestartIsAllowed(now: number): boolean {
    return this.automaticRestartTimes.filter((time) => now - time < this.automaticRestartWindowSeconds).length < this.maxAutomaticRestarts;
  }

  /** Ends the current streak and any outstanding offer, but keeps knowing the backend has been healthy before and how many automatic restarts were used. Call it after a restart finishes: if the new process still does not answer, a fresh streak starts and the offer returns after the offer threshold. */
  clearStreak(): void {
    this.unresponsiveSince = null;
    this.lastOfferAt = null;
  }
}
