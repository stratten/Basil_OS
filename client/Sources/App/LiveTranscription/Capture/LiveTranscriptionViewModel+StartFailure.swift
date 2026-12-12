import Foundation

/// Words the Start-failure banner uses, kept free of view-model state so they can be tested on their own.
enum MeetingStartFailureMessage {
    /// A plain sentence that names the step that failed and why, and says nothing was recorded.
    static func make(error: Error, step: String) -> String {
        let reason = reason(for: error)
        return "Recording could not start while \(step). \(reason) Nothing was recorded, so you can try Start again."
    }

    static func reason(for error: Error) -> String {
        let detail: String
        if let webSocketError = error as? WebSocketError {
            detail = webSocketError.localizedDescription
        } else {
            detail = error.localizedDescription
        }
        let trimmed = detail.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "No further detail was reported." }
        return trimmed.hasSuffix(".") ? trimmed : trimmed + "."
    }
}

extension LiveTranscriptionViewModel {

    /// Undoes a Start that never reached recording.
    ///
    /// Unlike a normal Stop it runs no post-stop automation and does not open the just-finished meeting, because nothing was recorded. Opening it is what made a failed Start look like a meeting that had instantly ended.
    func rollBackFailedStart(_ error: Error, step: String) {
        let message = MeetingStartFailureMessage.make(error: error, step: step)
        // Written to the system log as well as the desktop log, so a release build records which step failed.
        NSLog("BASIL: recording start failed while \(step): \(MeetingStartFailureMessage.reason(for: error))")
        #if DEBUG
        DevLogger.shared.error("Failed to start recording while \(step): \(error)", context: "LiveTranscriptionViewModel")
        #else
        DevLogger.shared.error("Failed to start recording while \(step): \(error.localizedDescription)", context: "LiveTranscriptionViewModel")
        #endif

        let resumedFrom = recordingMode == .resume ? resumedFromMeetingId : nil
        // A resumed part shares the original meeting's folder, so only a brand-new meeting's ids are discarded.
        let abandonedMeetingIds = resumedFrom == nil
            ? [microphoneMeetingId, systemAudioMeetingId].compactMap { $0 }
            : []

        stopRecording(runPostStopActions: false)
        hasRecordedAudio = false
        hasTranscription = false

        // A start that never reached recording must not leave a meeting app bound for the next, manual one.
        isAwaitingAutoEndSource = false
        autoStartedBundleID = nil
        updateMicrophoneAudioLevel(0.0)
        connectionState = .error
        statusMessage = message
        startFailureMessage = message

        if let resumedFrom {
            Task { await selectMeeting(resumedFrom) }
        }
        guard !abandonedMeetingIds.isEmpty else { return }
        Task {
            for meetingId in abandonedMeetingIds {
                do {
                    _ = try await APIClient.shared.discardMeetingRecording(id: meetingId)
                } catch {
                    DevLogger.shared.error("Failed to discard the empty recording \(meetingId) after a failed start: \(error.localizedDescription)", context: "LiveTranscriptionViewModel")
                }
            }
            await loadMeetingHistory()
        }
    }
}
