import XCTest
@testable import BasilClient

/// A Start that fails must say so and must not look like a meeting that ended.
///
/// Before this, the failure path called a normal Stop, which opened the just-finished meeting with Resume and Start New buttons and showed no error, so a failed Start read as an instantly ended meeting.
@MainActor
final class MeetingStartFailureTests: XCTestCase {
    func testMessageNamesTheStepAndSaysNothingWasRecorded() {
        let error = NSError(domain: "test", code: 1, userInfo: [NSLocalizedDescriptionKey: "The request timed out."])

        let message = MeetingStartFailureMessage.make(error: error, step: "connecting the audio sources")

        XCTAssertTrue(message.contains("connecting the audio sources"))
        XCTAssertTrue(message.contains("The request timed out."))
        XCTAssertTrue(message.contains("Nothing was recorded"))
    }

    func testMessageUsesTheWebSocketErrorDescriptionRatherThanTheGenericOne() {
        let message = MeetingStartFailureMessage.make(error: WebSocketError.invalidResponse, step: "reading the transcription settings")

        XCTAssertTrue(message.contains("Invalid response from server."))
    }

    func testMessageDoesNotDoubleTheFullStop() {
        let reason = MeetingStartFailureMessage.reason(for: NSError(domain: "test", code: 2, userInfo: [NSLocalizedDescriptionKey: "Already ends in a stop."]))

        XCTAssertEqual(reason, "Already ends in a stop.")
    }

    func testRollbackReturnsToAnIdleViewInsteadOfOpeningAFinishedMeeting() {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.isRecording = true
        viewModel.connectionState = .connecting
        viewModel.hasRecordedAudio = false

        viewModel.rollBackFailedStart(WebSocketError.invalidResponse, step: "reading the transcription settings")

        XCTAssertFalse(viewModel.isRecording)
        XCTAssertFalse(viewModel.isViewingPastMeeting, "A failed Start must not open the just-finished meeting view.")
        XCTAssertNil(viewModel.selectedMeetingId)
        XCTAssertFalse(viewModel.hasRecordedAudio, "Nothing was recorded, so the post-processing tools must not appear.")
        XCTAssertFalse(viewModel.hasTranscription)
        XCTAssertEqual(viewModel.connectionState, .error)
    }

    func testRollbackPublishesTheFailureMessageForTheBanner() throws {
        let viewModel = LiveTranscriptionViewModel()

        viewModel.rollBackFailedStart(WebSocketError.invalidResponse, step: "connecting the audio sources")

        let banner = try XCTUnwrap(viewModel.startFailureMessage)
        XCTAssertTrue(banner.contains("connecting the audio sources"))
        XCTAssertEqual(viewModel.statusMessage, banner)
    }

    func testRollbackClearsAutoEndBindingsSoTheNextManualStartIsNotBoundToAMeetingApp() {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.isAwaitingAutoEndSource = true
        viewModel.autoStartedBundleID = "us.zoom.xos"

        viewModel.rollBackFailedStart(WebSocketError.invalidResponse, step: "connecting the audio sources")

        XCTAssertFalse(viewModel.isAwaitingAutoEndSource)
        XCTAssertNil(viewModel.autoStartedBundleID)
    }
}
