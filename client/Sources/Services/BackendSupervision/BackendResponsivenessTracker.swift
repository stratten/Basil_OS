import Foundation

/// Pure state machine behind ``BackendResponsivenessMonitor``: it is told the result of each backend health probe and says when the backend has been unresponsive for long enough to offer the user a restart, and for long enough that Basil should restart it without asking. It owns no clock, timer, or network, so a test can drive it with explicit times.
///
/// Probes that fail before the backend has ever answered are ignored, because a backend that is still starting up is not a frozen one. A single successful probe clears the unresponsive streak, so a backend that is merely slow, or that answers between long stalls, never reaches either step.
///
/// Automatic restarts are rationed: a backend that crashes as soon as it starts would otherwise be restarted forever, so after ``maxAutomaticRestarts`` within ``automaticRestartWindowSeconds`` the tracker goes back to only offering a restart.
struct BackendResponsivenessTracker {
    enum Event: Equatable {
        /// Every probe has failed for ``offerAfterSeconds`` or more, and no offer is outstanding or the re-offer interval has passed. `unresponsiveSeconds` is the length of the streak so far.
        case offerRestart(unresponsiveSeconds: Double)
        /// Every probe has failed for ``restartAfterSeconds`` or more and the automatic-restart allowance is not used up. The restart is counted against the allowance when this is returned.
        case restartAutomatically(unresponsiveSeconds: Double)
        /// The backend answered after a restart offer had been made for the streak that just ended.
        case recoveredAfterOffer
    }

    let offerAfterSeconds: Double
    let restartAfterSeconds: Double
    let reofferAfterSeconds: Double
    let maxAutomaticRestarts: Int
    let automaticRestartWindowSeconds: Double
    private(set) var hasBeenHealthy = false
    private(set) var unresponsiveSince: Double?
    private(set) var lastOfferAt: Double?
    private var automaticRestartTimes: [Double] = []

    init(
        offerAfterSeconds: Double,
        restartAfterSeconds: Double,
        reofferAfterSeconds: Double,
        maxAutomaticRestarts: Int = 3,
        automaticRestartWindowSeconds: Double = 600
    ) {
        self.offerAfterSeconds = offerAfterSeconds
        self.restartAfterSeconds = restartAfterSeconds
        self.reofferAfterSeconds = reofferAfterSeconds
        self.maxAutomaticRestarts = maxAutomaticRestarts
        self.automaticRestartWindowSeconds = automaticRestartWindowSeconds
    }

    /// Records one probe result taken at monotonic time `now` (seconds).
    mutating func record(isHealthy: Bool, now: Double) -> Event? {
        if isHealthy {
            let hadOffer = lastOfferAt != nil
            hasBeenHealthy = true
            unresponsiveSince = nil
            lastOfferAt = nil
            return hadOffer ? .recoveredAfterOffer : nil
        }
        guard hasBeenHealthy else { return nil }
        guard let since = unresponsiveSince else {
            unresponsiveSince = now
            return nil
        }
        let streak = now - since
        if streak >= restartAfterSeconds, automaticRestartIsAllowed(at: now) {
            automaticRestartTimes.append(now)
            return .restartAutomatically(unresponsiveSeconds: streak)
        }
        guard streak >= offerAfterSeconds else { return nil }
        if let offeredAt = lastOfferAt, now - offeredAt < reofferAfterSeconds { return nil }
        lastOfferAt = now
        return .offerRestart(unresponsiveSeconds: streak)
    }

    /// Whether an automatic restart would be allowed if the streak reached ``restartAfterSeconds`` at `now`.
    func automaticRestartIsAllowed(at now: Double) -> Bool {
        automaticRestartTimes.filter { now - $0 < automaticRestartWindowSeconds }.count < maxAutomaticRestarts
    }

    /// Ends the current unresponsive streak and any outstanding offer, but keeps knowing the backend has been healthy before and how many automatic restarts have been used. Call it after a restart finishes: if the new process still does not answer, a fresh streak starts and the offer returns after ``offerAfterSeconds``.
    mutating func clearStreak() {
        unresponsiveSince = nil
        lastOfferAt = nil
    }
}
