import XCTest
@testable import BasilClient

@MainActor
final class LiveEngineFailureMessageTests: XCTestCase {
    func testAFailedPreinitializeResponseYieldsTheBackendsReason() {
        let json: [String: Any] = ["status": "failed", "is_initialized": false, "last_initialize_error": "OSError: no space left on device"]
        XCTAssertEqual(
            LiveTranscriptionViewModel.preinitializeFailureReason(status: "failed", json: json),
            "OSError: no space left on device"
        )
    }

    func testAFailedPreinitializeResponseWithoutAReasonStillFails() {
        XCTAssertEqual(
            LiveTranscriptionViewModel.preinitializeFailureReason(status: "failed", json: ["status": "failed", "last_initialize_error": "  "]),
            "The live transcription engine could not be loaded."
        )
        XCTAssertEqual(
            LiveTranscriptionViewModel.preinitializeFailureReason(status: "failed", json: ["status": "failed", "last_initialize_error": NSNull()]),
            "The live transcription engine could not be loaded."
        )
    }

    func testLoadedPreinitializeStatusesAreNotFailures() {
        XCTAssertNil(LiveTranscriptionViewModel.preinitializeFailureReason(status: "initialized", json: ["status": "initialized"]))
        XCTAssertNil(LiveTranscriptionViewModel.preinitializeFailureReason(status: "already_initialized", json: ["status": "already_initialized"]))
    }

    func testThePreinitializeFailureMessageNamesTheReasonAndSaysStartStillWorks() {
        let message = LiveTranscriptionViewModel.preinitializeFailureStatusMessage(reason: "OSError: no space left on device")
        XCTAssertTrue(message.contains("OSError: no space left on device."))
        XCTAssertTrue(message.contains("You can still press Start"))
        XCTAssertFalse(message.contains("Ready to start transcription"))
        XCTAssertFalse(message.contains(".."), "a reason that already ends in a full stop must not gain a second one")
        XCTAssertFalse(LiveTranscriptionViewModel.preinitializeFailureStatusMessage(reason: "Already ends here.").contains(".."))
    }

    func testTheUnavailableMessageNamesTheReasonWhenOneWasReported() {
        let message = LiveTranscriptionViewModel.liveTranscriptionUnavailableMessage(detail: "OSError: model download blocked")
        XCTAssertTrue(message.contains("OSError: model download blocked."))
        XCTAssertTrue(message.contains("Recording continues"))
    }

    func testTheUnavailableMessageFallsBackWhenNoReasonWasReported() {
        XCTAssertEqual(
            LiveTranscriptionViewModel.liveTranscriptionUnavailableMessage(detail: nil),
            "Live transcription unavailable; recording continues"
        )
        XCTAssertEqual(
            LiveTranscriptionViewModel.liveTranscriptionUnavailableMessage(detail: "   "),
            "Live transcription unavailable; recording continues"
        )
    }

    func testAnUnavailableStatusFrameDecodesItsDetail() throws {
        let frame = """
        {"status":"live_transcription_unavailable","detail":"OSError: model download blocked","lines":[],"buffer_transcription":"","buffer_diarization":"","buffer_translation":"","remaining_time_transcription":0.0,"remaining_time_diarization":0.0,"line_complete":false}
        """
        let response = try JSONDecoder().decode(LiveTranscriptionResponse.self, from: Data(frame.utf8))
        XCTAssertEqual(response.status, LiveTranscriptionViewModel.liveTranscriptionUnavailableStatus)
        XCTAssertEqual(response.detail, "OSError: model download blocked")
    }

    func testAStatusFrameWithoutDetailStillDecodes() throws {
        let frame = """
        {"status":"recording_only","lines":[],"buffer_transcription":"","buffer_diarization":"","buffer_translation":"","remaining_time_transcription":0.0,"remaining_time_diarization":0.0,"line_complete":false}
        """
        let response = try JSONDecoder().decode(LiveTranscriptionResponse.self, from: Data(frame.utf8))
        XCTAssertEqual(response.status, LiveTranscriptionViewModel.recordingOnlyStatus)
        XCTAssertNil(response.detail)
    }

    func testMicrophoneStartErrorsTellTheUserWhatToChange() {
        XCTAssertTrue(MicrophoneStartError.accessDenied.localizedDescription.contains("System Settings"))
        XCTAssertTrue(MicrophoneStartError.accessDenied.localizedDescription.contains("Microphone"))
        XCTAssertTrue(MicrophoneStartError.noInputDevice.localizedDescription.contains("Sound, Input"))
    }

    func testAMicrophoneStartErrorReachesTheStartFailureBanner() {
        let message = MeetingStartFailureMessage.make(error: MicrophoneStartError.accessDenied, step: "checking microphone access")
        XCTAssertTrue(message.contains("while checking microphone access"))
        XCTAssertTrue(message.contains("Microphone access is off for Basil"))
        XCTAssertTrue(message.contains("Nothing was recorded"))
    }

    func testAnInputFormatWithNoRateOrChannelsIsNotUsable() {
        XCTAssertFalse(LiveTranscriptionViewModel.isUsableInputFormat(sampleRate: 0, channelCount: 1))
        XCTAssertFalse(LiveTranscriptionViewModel.isUsableInputFormat(sampleRate: 48_000, channelCount: 0))
        XCTAssertTrue(LiveTranscriptionViewModel.isUsableInputFormat(sampleRate: 48_000, channelCount: 1))
    }

    func testALatePreinitializeNeverTouchesARecordingInProgress() {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.isRecording = true
        viewModel.transcriptionState = .transcribing
        viewModel.statusMessage = "Recording and transcribing..."

        viewModel.finishPreinitialize(statusMessage: "Live transcription is not ready: late failure.")

        XCTAssertEqual(viewModel.transcriptionState, .transcribing)
        XCTAssertEqual(viewModel.statusMessage, "Recording and transcribing...")
    }

    func testALatePreinitializeStillClearsTheLoadingStateOfARecordingSoTheBubbleIsNotStuckProcessing() {
        // Recorded in the log of 2026-12-10 11:01: Start ran, initialize() then set loading, recording began, and the pre-load answered afterward.
        let viewModel = LiveTranscriptionViewModel()
        viewModel.isRecording = true
        viewModel.transcriptionState = .loadingModels
        viewModel.statusMessage = "Recording and transcribing..."

        viewModel.finishPreinitialize(statusMessage: "Ready to start transcription")

        XCTAssertEqual(viewModel.transcriptionState, .idle)
        XCTAssertEqual(viewModel.statusMessage, "Recording and transcribing...", "The recording's own message is left alone")

        viewModel.isRecording = false
        XCTAssertNotEqual(viewModel.transcriptionState, .loadingModels, "Nothing is left that would show the bubble as processing after the stop")
    }

    func testPreinitializeLeavesTheLoadingStateAndShowsTheLiveMessageWhenLiveIsOn() {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.sessionLiveTranscriptionEnabled = true
        viewModel.transcriptionState = .loadingModels

        viewModel.finishPreinitialize(statusMessage: "Ready to start transcription")

        XCTAssertEqual(viewModel.transcriptionState, .idle)
        XCTAssertEqual(viewModel.statusMessage, "Ready to start transcription")
    }

    func testARecordOnlyMeetingKeepsItsOwnMessageWhenAStaleLiveFailureArrives() {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.sessionLiveTranscriptionEnabled = false
        viewModel.transcriptionState = .loadingModels

        viewModel.finishPreinitialize(statusMessage: LiveTranscriptionViewModel.preinitializeFailureStatusMessage(reason: "OSError: x"))

        XCTAssertEqual(viewModel.transcriptionState, .idle)
        XCTAssertEqual(viewModel.statusMessage, LiveTranscriptionViewModel.recordOnlyIdleStatusMessage)
    }

    func testTheUnavailableHandlerShowsTheRealReasonWhileRecording() {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.isRecording = true
        viewModel.sessionLiveTranscriptionEnabled = true

        viewModel.handleLiveTranscriptionUnavailable(detail: "OSError: model download blocked")

        XCTAssertFalse(viewModel.sessionLiveTranscriptionEnabled)
        XCTAssertTrue(viewModel.liveTranscriptionWasDisabledThisPart)
        XCTAssertTrue(viewModel.statusMessage.contains("OSError: model download blocked."))
    }
}
