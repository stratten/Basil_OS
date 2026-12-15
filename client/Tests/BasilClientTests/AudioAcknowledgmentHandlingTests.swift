import XCTest
@testable import BasilClient

/// Proves how the view model applies the backend's `audio_ack` messages: an acknowledgment from the current socket releases retained audio, one from a replaced socket is consumed but ignored, anything else is left for the transcript decoder, and retained audio is only forgotten when a recording really starts or ends.
@MainActor
final class AudioAcknowledgmentHandlingTests: XCTestCase {
    private func makeTask() throws -> URLSessionWebSocketTask {
        let url = try XCTUnwrap(URL(string: "ws://127.0.0.1:9/never-resumed"))
        return URLSession.shared.webSocketTask(with: url)
    }

    private func connect(_ retention: OutboundAudioRetention, chunkBytes: Int) {
        retention.replay(currentElapsed: 0, timing: { _ in }, send: { _ in }, goLive: {})
        retention.submit(Data(repeating: 1, count: chunkBytes), startElapsed: 0, canSend: { true }, send: { _ in })
    }

    private func ack(_ bytes: Int) -> URLSessionWebSocketTask.Message {
        .string("{\"type\": \"audio_ack\", \"bytes_received\": \(bytes)}")
    }

    func testAcknowledgmentFromTheCurrentSocketReleasesRetainedAudio() throws {
        let viewModel = LiveTranscriptionViewModel()
        let task = try makeTask()
        viewModel.microphoneWebSocketTask = task
        connect(viewModel.microphoneAudioRetention, chunkBytes: 3_200)

        XCTAssertTrue(viewModel.consumeAudioAcknowledgment(ack(3_200), from: task, source: .microphone))
        XCTAssertEqual(viewModel.microphoneAudioRetention.retainedByteCount, 0)
    }

    func testAcknowledgmentFromAReplacedSocketIsConsumedButIgnored() throws {
        let viewModel = LiveTranscriptionViewModel()
        let oldTask = try makeTask()
        let currentTask = try makeTask()
        viewModel.microphoneWebSocketTask = currentTask
        connect(viewModel.microphoneAudioRetention, chunkBytes: 3_200)

        XCTAssertTrue(viewModel.consumeAudioAcknowledgment(ack(3_200), from: oldTask, source: .microphone), "It must not reach the transcript decoder")
        XCTAssertEqual(viewModel.microphoneAudioRetention.retainedByteCount, 3_200, "A count from a dead connection says nothing about the current one")
    }

    func testAcknowledgmentsAreRoutedToTheirOwnSource() throws {
        let viewModel = LiveTranscriptionViewModel()
        let micTask = try makeTask()
        let systemTask = try makeTask()
        viewModel.microphoneWebSocketTask = micTask
        viewModel.systemAudioWebSocketTask = systemTask
        connect(viewModel.microphoneAudioRetention, chunkBytes: 3_200)
        connect(viewModel.systemAudioSender.retention, chunkBytes: 6_400)

        XCTAssertTrue(viewModel.consumeAudioAcknowledgment(ack(6_400), from: systemTask, source: .systemAudio))
        XCTAssertEqual(viewModel.systemAudioSender.retention.retainedByteCount, 0)
        XCTAssertEqual(viewModel.microphoneAudioRetention.retainedByteCount, 3_200)
    }

    func testTranscriptAndStatusMessagesAreNotConsumed() throws {
        let viewModel = LiveTranscriptionViewModel()
        let task = try makeTask()
        viewModel.microphoneWebSocketTask = task
        XCTAssertFalse(viewModel.consumeAudioAcknowledgment(.string("{\"status\": \"recording_only\", \"lines\": []}"), from: task, source: .microphone))
        XCTAssertFalse(viewModel.consumeAudioAcknowledgment(.data(Data([0xFF, 0xFE, 0x00])), from: task, source: .microphone))
        XCTAssertFalse(viewModel.consumeAudioAcknowledgment(.string("{\"type\": \"audio_ack\"}"), from: task, source: .microphone), "A malformed acknowledgment is not an acknowledgment")
    }

    func testAcknowledgmentArrivingAsABinaryFrameIsStillRecognized() throws {
        let viewModel = LiveTranscriptionViewModel()
        let task = try makeTask()
        viewModel.microphoneWebSocketTask = task
        connect(viewModel.microphoneAudioRetention, chunkBytes: 3_200)
        let frame = URLSessionWebSocketTask.Message.data(Data("{\"type\":\"audio_ack\",\"bytes_received\":3200}".utf8))
        XCTAssertTrue(viewModel.consumeAudioAcknowledgment(frame, from: task, source: .microphone))
        XCTAssertEqual(viewModel.microphoneAudioRetention.retainedByteCount, 0)
    }

    func testRepeatedRecordingAssignmentDoesNotForgetAudioButARealChangeDoes() {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.isRecording = true
        connect(viewModel.microphoneAudioRetention, chunkBytes: 3_200)
        viewModel.isRecording = true
        XCTAssertEqual(viewModel.microphoneAudioRetention.retainedByteCount, 3_200, "Recording start assigns true twice; the second must not wipe the first connection's audio")
        XCTAssertTrue(viewModel.microphoneAudioRetention.isSendingLive)

        viewModel.isRecording = false
        XCTAssertEqual(viewModel.microphoneAudioRetention.retainedByteCount, 0)
        XCTAssertEqual(viewModel.systemAudioSender.retention.retainedByteCount, 0)
        XCTAssertNil(viewModel.audioStallWatchdogTask, "The watchdog must not outlive the recording")
    }

    func testWatchdogRunsOnlyWhileRecording() {
        let viewModel = LiveTranscriptionViewModel()
        XCTAssertNil(viewModel.audioStallWatchdogTask)
        viewModel.isRecording = true
        XCTAssertNotNil(viewModel.audioStallWatchdogTask)
        viewModel.isRecording = false
        XCTAssertNil(viewModel.audioStallWatchdogTask)
    }

    func testSocketsOptInToAcknowledgmentsAndTimingMessageIsWellFormed() throws {
        XCTAssertEqual(LiveTranscriptionViewModel.audioAcknowledgmentQueryItem.name, "audio_ack")
        XCTAssertEqual(LiveTranscriptionViewModel.audioAcknowledgmentQueryItem.value, "true")

        let message = LiveTranscriptionViewModel.nativeStreamTimingMessage(offsetSeconds: 12.34567)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(message.utf8)) as? [String: Any])
        XCTAssertEqual(object["type"] as? String, "native_stream_timing")
        XCTAssertEqual(try XCTUnwrap(object["stream_offset_seconds"] as? Double), 12.3457, accuracy: 0.00001)
        let negative = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(LiveTranscriptionViewModel.nativeStreamTimingMessage(offsetSeconds: -3).utf8)) as? [String: Any])
        XCTAssertEqual(negative["stream_offset_seconds"] as? Double, 0)
    }

    func testStallCheckDoesNothingWhenNotRecordingOrWhenNothingIsStalled() throws {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.microphoneWebSocketTask = try makeTask()
        viewModel.recoverSocketsThatStoppedConfirmingAudio()
        XCTAssertEqual(viewModel.microphoneReconnectAttempt, 0)
        viewModel.isRecording = true
        viewModel.recoverSocketsThatStoppedConfirmingAudio()
        XCTAssertEqual(viewModel.microphoneReconnectAttempt, 0, "A healthy retention never triggers a recovery")
        viewModel.isRecording = false
    }

    func testAudioHeldBackForLessThanTheGracePeriodDoesNotTriggerARecovery() throws {
        let viewModel = LiveTranscriptionViewModel()
        viewModel.isRecording = true
        viewModel.microphoneWebSocketTask = try makeTask()
        viewModel.systemAudioWebSocketTask = try makeTask()
        // A chunk captured before the socket went live is held back, which is normal while connecting.
        viewModel.microphoneAudioRetention.submit(Data(repeating: 1, count: 3_200), startElapsed: 0, canSend: { false }, send: { _ in })
        viewModel.systemAudioSender.retention.submit(Data(repeating: 1, count: 3_200), startElapsed: 0, canSend: { false }, send: { _ in })
        viewModel.recoverSocketsThatStoppedConfirmingAudio()
        XCTAssertEqual(viewModel.microphoneReconnectAttempt, 0)
        XCTAssertEqual(viewModel.systemAudioReconnectAttempt, 0)
        viewModel.isRecording = false
    }
}
