import Foundation

/// Audio that has been captured but not yet confirmed as recorded by the backend, kept so it can be replayed after a reconnect.
///
/// The backend sends `audio_ack` messages that count the audio bytes it has recorded on the current socket. Everything up to that count can be dropped. Whatever is left was either never sent, or sent to a socket that died or stalled before the backend recorded it, so a new socket replays it in order before live audio resumes.
///
/// One instance serves one source (microphone or system audio) and may be called from the capture thread, the main actor and a sender queue. Every method takes the same lock, and the closures passed to `submit` and `replay` run while it is held so a chunk can never slip between the end of a replay and the start of live sending. Those closures must only enqueue work; they must not call back into this object.
///
/// Live sending is allowed only while `isLive` is true, and `isLive` becomes true only through `replay`. A chunk submitted while sending is not allowed is retained but not sent, which keeps the sent audio contiguous: after any suspension the next replay starts from the first unacknowledged chunk and sends everything after it.
final class OutboundAudioRetention: @unchecked Sendable {
    struct Chunk {
        /// Where the chunk begins on the recording clock, in seconds.
        let startElapsed: TimeInterval
        let data: Data
        fileprivate let absoluteStart: UInt64
        fileprivate var absoluteEnd: UInt64 { absoluteStart + UInt64(data.count) }
    }

    struct ReplayResult: Equatable {
        var replayedChunks: Int
        var replayedBytes: Int
        /// Audio that could not be kept because the retention limit was reached before the backend confirmed it.
        var discardedBytes: UInt64
        /// True when the replay started with audio the previous socket may already have delivered, because that socket never confirmed anything.
        var droppedUnconfirmedAudio: Bool
    }

    /// 16 kHz mono Int16.
    static let bytesPerSecond = 32_000
    /// How much unconfirmed audio is kept: twenty minutes, about 38 MB per source.
    static let defaultMaxBytes = 20 * 60 * bytesPerSecond
    /// With a backend that never confirms anything, only this much is kept, because a replay could not tell what was already recorded.
    static let maxBytesWithoutConfirmation = 10 * bytesPerSecond
    /// A live socket whose oldest sent audio has gone this long without confirmation is treated as stalled.
    static let stalledAfterSeconds: TimeInterval = 30
    /// A socket that exists while captured audio has been held back, not sent, for this long is treated as starved: nothing is stalled on the backend, the audio simply is not being sent.
    static let starvedAfterSeconds: TimeInterval = 10

    private let lock = NSLock()
    private let maxBytes: Int
    private let uptime: () -> TimeInterval
    private var chunks: [Chunk] = []
    private var retainedBytes = 0
    private var totalAppended: UInt64 = 0
    /// The absolute byte position that the current socket counts as its byte zero.
    private var connectionBase: UInt64 = 0
    /// The absolute byte position up to which audio has been handed to the current socket.
    private var sentThrough: UInt64 = 0
    private var isLive = false
    private var hasHadConnection = false
    private var confirmationSeen = false
    private var awaitingSince: TimeInterval?
    /// When the oldest chunk that was captured but held back, not sent, arrived. Cleared by `replay`, which sends everything held back.
    private var heldBackSince: TimeInterval?
    private var discardedBytes: UInt64 = 0

    init(
        maxBytes: Int = OutboundAudioRetention.defaultMaxBytes,
        uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.maxBytes = maxBytes
        self.uptime = uptime
    }

    /// Reads the byte count out of a backend acknowledgment message, or returns nil for any other message.
    static func acknowledgedBytes(inMessage text: String) -> UInt64? {
        guard text.contains("\"audio_ack\""),
              let data = text.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["type"] as? String == "audio_ack",
              let number = object["bytes_received"] as? NSNumber,
              number.int64Value >= 0 else { return nil }
        return UInt64(number.int64Value)
    }

    /// Retains `data`, and sends it right away when sending is allowed.
    ///
    /// - Parameter canSend: Evaluated under the lock. When it is false the chunk is retained only, and live sending stays off until the next `replay`.
    func submit(_ data: Data, startElapsed: TimeInterval, canSend: () -> Bool, send: (Chunk) -> Void) {
        guard !data.isEmpty else { return }
        lock.lock()
        defer { lock.unlock() }

        let chunk = Chunk(startElapsed: startElapsed, data: data, absoluteStart: totalAppended)
        chunks.append(chunk)
        retainedBytes += data.count
        totalAppended += UInt64(data.count)
        evictIfOverLimit()

        if isLive && canSend() {
            send(chunk)
            sentThrough = chunk.absoluteEnd
            if awaitingSince == nil { awaitingSince = uptime() }
        } else {
            isLive = false
            awaitingSince = nil
            if heldBackSince == nil { heldBackSince = uptime() }
        }
    }

    /// Starts a new socket: tells it where the retained audio begins, replays everything the backend has not confirmed in order, and turns live sending on, all without letting a new chunk in between.
    ///
    /// - Parameters:
    ///   - currentElapsed: Used for the timing control when nothing is retained.
    ///   - timing: Sends the stream-timing control carrying the elapsed time of the first chunk about to be sent.
    ///   - send: Sends one replayed chunk.
    ///   - goLive: Runs last, still under the lock, to open whatever gate lets live chunks through.
    @discardableResult
    func replay(
        currentElapsed: TimeInterval,
        timing: (TimeInterval) -> Void,
        send: (Chunk) -> Void,
        goLive: () -> Void
    ) -> ReplayResult {
        lock.lock()
        defer { lock.unlock() }

        // A previous socket that never confirmed anything may have recorded all of it, so replaying would duplicate audio.
        var droppedUnconfirmed = false
        if hasHadConnection && !confirmationSeen && !chunks.isEmpty {
            chunks.removeAll()
            retainedBytes = 0
            droppedUnconfirmed = true
        }

        let base = chunks.first?.absoluteStart ?? totalAppended
        connectionBase = base
        sentThrough = base
        confirmationSeen = false
        hasHadConnection = true

        timing(chunks.first?.startElapsed ?? currentElapsed)
        var replayedBytes = 0
        for chunk in chunks {
            send(chunk)
            sentThrough = chunk.absoluteEnd
            replayedBytes += chunk.data.count
        }
        isLive = true
        heldBackSince = nil
        awaitingSince = chunks.isEmpty ? nil : uptime()
        goLive()
        return ReplayResult(
            replayedChunks: chunks.count,
            replayedBytes: replayedBytes,
            discardedBytes: discardedBytes,
            droppedUnconfirmedAudio: droppedUnconfirmed
        )
    }

    /// Applies the backend's count for the current socket and drops the audio it covers.
    func acknowledge(connectionBytes: UInt64) {
        lock.lock()
        defer { lock.unlock() }

        confirmationSeen = true
        let covered = min(connectionBase + connectionBytes, sentThrough)
        var removeCount = 0
        var removedBytes = 0
        for chunk in chunks {
            guard chunk.absoluteEnd <= covered else { break }
            removeCount += 1
            removedBytes += chunk.data.count
        }
        if removeCount > 0 {
            chunks.removeFirst(removeCount)
            retainedBytes -= removedBytes
        }
        let hasSentUnconfirmed = chunks.first.map { $0.absoluteStart < sentThrough } ?? false
        awaitingSince = hasSentUnconfirmed ? uptime() : nil
    }

    /// True when the current socket is live, has been sending, and has gone too long without the backend confirming anything.
    /// Only a backend that has confirmed audio on this socket can be judged, so one that does not send confirmations is never reported stalled.
    func isStalled(now: TimeInterval? = nil) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard isLive, confirmationSeen, let since = awaitingSince else { return false }
        return (now ?? uptime()) - since > Self.stalledAfterSeconds
    }

    /// True when audio has been captured and held back for too long while live sending is off. This is the state a deferred chunk leaves behind: nothing is sent until a replay turns live sending back on, and neither `isStalled` (which needs live sending) nor a missing socket would ever notice. The caller recovers the socket, and the replay sends everything held back.
    func isStarved(now: TimeInterval? = nil) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !isLive, let since = heldBackSince else { return false }
        return (now ?? uptime()) - since > Self.starvedAfterSeconds
    }

    /// Restarts the clock `isStalled` judges, so time spent paused is not counted as time the backend went without confirming audio. Audio sent before a pause is confirmed, or not, while paused; on resume the backend gets a fresh `stalledAfterSeconds` to confirm what is still outstanding.
    func restartStallClock() {
        lock.lock()
        defer { lock.unlock() }
        if awaitingSince != nil { awaitingSince = uptime() }
    }

    /// Forgets everything, for the start or end of a recording.
    func reset() {
        lock.lock()
        chunks.removeAll()
        retainedBytes = 0
        totalAppended = 0
        connectionBase = 0
        sentThrough = 0
        isLive = false
        hasHadConnection = false
        confirmationSeen = false
        awaitingSince = nil
        heldBackSince = nil
        discardedBytes = 0
        lock.unlock()
    }

    var retainedByteCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return retainedBytes
    }

    var retainedSeconds: TimeInterval {
        Double(retainedByteCount) / Double(Self.bytesPerSecond)
    }

    var totalDiscardedBytes: UInt64 {
        lock.lock()
        defer { lock.unlock() }
        return discardedBytes
    }

    var isSendingLive: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isLive
    }

    private func evictIfOverLimit() {
        let limit = confirmationSeen || !hasHadConnection ? maxBytes : min(maxBytes, Self.maxBytesWithoutConfirmation)
        guard retainedBytes > limit else { return }
        var removeCount = 0
        var removedBytes = 0
        for chunk in chunks where retainedBytes - removedBytes > limit {
            removeCount += 1
            removedBytes += chunk.data.count
        }
        guard removeCount > 0 else { return }
        chunks.removeFirst(removeCount)
        retainedBytes -= removedBytes
        discardedBytes += UInt64(removedBytes)
    }
}
