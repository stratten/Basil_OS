import Foundation

// MARK: - Audio retention and replay
//
// Each source keeps the audio the backend has not yet confirmed (see `OutboundAudioRetention`). A socket that dies or stalls is replaced by `recover*WebSocket`, and the replacement replays the unconfirmed audio before live audio resumes, so an outage costs no audio as long as it ends within the retention window.
extension LiveTranscriptionViewModel {
    /// Opts a socket in to `audio_ack` messages. A backend that does not know the parameter ignores it and never confirms anything, which the retention handles by not replaying.
    static let audioAcknowledgmentQueryItem = URLQueryItem(name: "audio_ack", value: "true")

    /// How often the watchdog looks for a socket that stopped confirming audio.
    static let audioStallCheckIntervalSeconds: UInt64 = 5

    nonisolated static func nativeStreamTimingMessage(offsetSeconds: TimeInterval) -> String {
        String(format: "{\"type\":\"native_stream_timing\",\"stream_offset_seconds\":%.4f}", max(0, offsetSeconds))
    }

    func audioRetention(for source: AudioSource) -> OutboundAudioRetention {
        switch source {
        case .microphone: return microphoneAudioRetention
        case .systemAudio: return systemAudioSender.retention
        }
    }

    /// Forgets retained audio when a recording starts or ends, and runs the stall watchdog for exactly the life of the recording.
    func recordingStateDidChangeForAudioRetention(isRecording: Bool) {
        microphoneAudioRetention.reset()
        systemAudioSender.retention.reset()
        audioStallWatchdogTask?.cancel()
        audioStallWatchdogTask = nil
        guard isRecording else { return }
        audioStallWatchdogTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: Self.audioStallCheckIntervalSeconds * 1_000_000_000)
                guard let self, !Task.isCancelled else { return }
                self.recoverSocketsThatStoppedConfirmingAudio()
            }
        }
    }

    /// Recovers a socket that is open and being written to but whose backend has stopped confirming audio, which is how a frozen backend looks from here: the socket never errors, because the kernel keeps accepting bytes.
    func recoverSocketsThatStoppedConfirmingAudio() {
        guard isRecording, !isCapturePaused else { return }
        if microphoneWebSocketTask != nil, !microphoneReconnectInFlight, microphoneAudioRetention.isStalled() {
            recoverMicrophoneWebSocket(reason: "backend stopped confirming microphone audio")
        }
        if #available(macOS 14.0, *),
           systemAudioWebSocketTask != nil, !systemAudioReconnectInFlight, systemAudioSender.retention.isStalled() {
            recoverSystemAudioWebSocket(reason: "backend stopped confirming system audio")
        }
        recoverSocketsWhoseAudioIsHeldBack()
    }

    /// Recovers a socket that exists while captured audio is being held back instead of sent. The capture side is healthy and nothing is stalled on the backend, so neither the confirmation check nor a missing-socket check can see it. The replay on the new socket sends everything held back.
    private func recoverSocketsWhoseAudioIsHeldBack() {
        if microphoneWebSocketTask != nil, !microphoneReconnectInFlight, microphoneAudioRetention.isStarved() {
            Self.logReleaseDiagnostic("microphone audio is captured but not being sent; replacing the socket")
            recoverMicrophoneWebSocket(reason: "captured microphone audio is not being sent")
        }
        if #available(macOS 14.0, *),
           systemAudioWebSocketTask != nil, !systemAudioReconnectInFlight, systemAudioSender.retention.isStarved() {
            Self.logReleaseDiagnostic("system audio is captured but not being sent; replacing the socket")
            recoverSystemAudioWebSocket(reason: "captured system audio is not being sent")
        }
    }

    /// Applies an `audio_ack` message and returns true when `message` was one, so the transcript decoder never sees it. An acknowledgment from a socket that has since been replaced is consumed but ignored, because its count refers to a connection that no longer exists.
    func consumeAudioAcknowledgment(
        _ message: URLSessionWebSocketTask.Message,
        from task: URLSessionWebSocketTask,
        source: AudioSource
    ) -> Bool {
        let text: String
        switch message {
        case .string(let value):
            text = value
        case .data(let data):
            guard let value = String(data: data, encoding: .utf8) else { return false }
            text = value
        @unknown default:
            return false
        }
        guard let bytes = OutboundAudioRetention.acknowledgedBytes(inMessage: text) else { return false }
        let currentTask = source == .microphone ? microphoneWebSocketTask : systemAudioWebSocketTask
        if task === currentTask {
            audioRetention(for: source).acknowledge(connectionBytes: bytes)
        }
        return true
    }

    /// Anchors a new socket's timeline at the first unconfirmed chunk, replays everything unconfirmed in order, and turns live sending on, all before any newer chunk can be sent. Throws when the timing control could not be sent, which the callers treat as a failed connect.
    func replayRetainedAudio(for source: AudioSource, on socket: URLSessionWebSocketTask) async throws {
        let currentElapsed = max(0, recordingClock.elapsedSeconds())
        var replayResult: OutboundAudioRetention.ReplayResult?
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let timing: (TimeInterval) -> Void = { offset in
                socket.send(.string(Self.nativeStreamTimingMessage(offsetSeconds: offset))) { error in
                    if let error {
                        continuation.resume(throwing: error)
                    } else {
                        continuation.resume(returning: ())
                    }
                }
                self.recordingClock.resetMarker(for: source)
            }
            switch source {
            case .microphone:
                replayResult = microphoneAudioRetention.replay(
                    currentElapsed: currentElapsed,
                    timing: timing,
                    send: { chunk in self.sendMicrophoneChunk(chunk, on: socket) },
                    goLive: { self.microphoneStreamTimingReady = true }
                )
            case .systemAudio:
                replayResult = systemAudioSender.replayRetainedAudio(
                    currentElapsed: currentElapsed,
                    timing: timing,
                    transport: socket
                )
            }
        }
        guard let replayResult else { return }
        if replayResult.replayedChunks > 0 || replayResult.droppedUnconfirmedAudio || replayResult.discardedBytes > 0 {
            let seconds = Double(replayResult.replayedBytes) / Double(OutboundAudioRetention.bytesPerSecond)
            let discardedSeconds = Double(replayResult.discardedBytes) / Double(OutboundAudioRetention.bytesPerSecond)
            DevLogger.shared.warning(
                "Replayed \(String(format: "%.1f", seconds)) s of unconfirmed \(source == .microphone ? "microphone" : "system") audio after reconnecting; \(String(format: "%.1f", discardedSeconds)) s exceeded the retention limit; dropped unconfirmed audio: \(replayResult.droppedUnconfirmedAudio)",
                context: "LiveTranscriptionViewModel"
            )
        }
    }

    /// Sends one microphone chunk on `socket`, preceded by a clock marker when one is due.
    func sendMicrophoneChunk(_ chunk: OutboundAudioRetention.Chunk, on socket: URLSessionWebSocketTask?) {
        guard let socket else { return }
        if recordingClock.claimMarker(for: .microphone, at: chunk.startElapsed) {
            socket.send(.string(Self.streamClockMarkerMessage(elapsedSeconds: chunk.startElapsed))) { _ in }
        }
        socket.send(.data(chunk.data)) { [weak self] error in
            guard let error else { return }
            DispatchQueue.main.async {
                #if DEBUG
                DevLogger.shared.error("[AUDIO ENGINE] Failed to send microphone audio data: \(error)", context: "LiveTranscriptionViewModel")
                #endif
                // The microphone socket is the one that died, so only it is recovered; a healthy system-audio stream is never disturbed.
                self?.recoverMicrophoneWebSocket(reason: "send failed: \(error.localizedDescription)")
            }
        }
    }
}
