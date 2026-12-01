import XCTest
@testable import BasilClient

@MainActor
final class AgentTaskAudioFailureMessageTests: XCTestCase {
    private func body(_ json: String) -> Data { Data(json.utf8) }

    func testABackendMessageWrittenForThePersonIsUsedAsWritten() {
        let message = "The transcription model chosen in Settings, Whisper Tiny (English), is not installed on this Mac."
        XCTAssertEqual(
            AgentTaskCaptureViewModel.plainBackendFailureMessage(from: body("{\"detail\": \"\(message)\"}")),
            message
        )
    }

    func testTheRawErrorTextWrittenForTheLogIsNotShown() {
        XCTAssertNil(
            AgentTaskCaptureViewModel.plainBackendFailureMessage(
                from: body("{\"detail\": \"Error processing agent-task audio: Parakeet bundle directory not found\"}")
            )
        )
    }

    func testAValidationErrorListIsNotShown() {
        XCTAssertNil(
            AgentTaskCaptureViewModel.plainBackendFailureMessage(
                from: body("{\"detail\": [{\"loc\": [\"body\"], \"msg\": \"field required\"}]}")
            )
        )
    }

    func testAMissingOrBlankDetailAndANonJsonBodyAreNotShown() {
        XCTAssertNil(AgentTaskCaptureViewModel.plainBackendFailureMessage(from: body("{}")))
        XCTAssertNil(AgentTaskCaptureViewModel.plainBackendFailureMessage(from: body("{\"detail\": \"   \"}")))
        XCTAssertNil(AgentTaskCaptureViewModel.plainBackendFailureMessage(from: body("Internal Server Error")))
        XCTAssertNil(AgentTaskCaptureViewModel.plainBackendFailureMessage(from: Data()))
    }

    func testAReadinessAnswerBlocksRecordingOnlyWhenNotReadyWithAMessage() throws {
        let missing = try JSONDecoder().decode(
            TranscriptionReadinessResponse.self,
            from: body("{\"ready\": false, \"code\": \"model_not_installed\", \"message\": \" Not installed. \", \"recommended\": null}")
        )
        XCTAssertEqual(missing.blockingMessage, "Not installed.")

        let ready = try JSONDecoder().decode(
            TranscriptionReadinessResponse.self,
            from: body("{\"ready\": true, \"code\": \"ready\", \"message\": \"\"}")
        )
        XCTAssertNil(ready.blockingMessage)

        let notReadyWithoutReason = try JSONDecoder().decode(
            TranscriptionReadinessResponse.self,
            from: body("{\"ready\": false, \"message\": \"\"}")
        )
        XCTAssertNil(notReadyWithoutReason.blockingMessage)
    }
}
