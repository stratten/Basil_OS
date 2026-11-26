import Foundation

/// Pure backoff and give-up policy for WebSocket reconnect attempts.
enum ReconnectBackoffPolicy {
    /// Stop retrying after this many failed connection attempts: about an hour of waiting at the delay cap. A recording whose backend is away should keep trying, because every attempt that succeeds resumes the recording, and `OutboundAudioRetention` replays whatever audio it still holds (the most recent twenty minutes) when it does.
    static let maxAttempts = 360

    /// The longest wait between attempts. A restarted backend is usually answering again within fifteen to twenty seconds, so a longer wait only adds dead time after it is back.
    static let maxDelaySeconds = 10.0

    /// Exponential delays of 1, 2, 4, and 8 seconds, then every 10 seconds.
    static func delaySeconds(forAttempt attempt: Int) -> Double {
        guard attempt > 0 else { return 0 }
        let exponent = min(attempt - 1, 5)
        return min(Double(1 << exponent), maxDelaySeconds)
    }

    static func shouldGiveUp(afterAttempt attempt: Int) -> Bool {
        attempt >= maxAttempts
    }
}
