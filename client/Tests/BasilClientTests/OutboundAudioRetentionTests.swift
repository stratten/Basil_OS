import XCTest
@testable import BasilClient

/// Proves that audio is kept until the backend confirms it, that a new socket replays exactly the unconfirmed audio in order and then goes live without a gap or a duplicate, and that a backend that cannot confirm audio is never replayed from and never reported stalled.
final class OutboundAudioRetentionTests: XCTestCase {
    private struct Sent: Equatable {
        var startElapsed: TimeInterval
        var byteCount: Int
        var marker: UInt8
    }

    private final class Harness {
        var now: TimeInterval = 0
        var sent: [Sent] = []
        var timings: [TimeInterval] = []
        var gateOpen = false
        var allowSending = true
        lazy var retention = OutboundAudioRetention(maxBytes: 10_000, uptime: { [unowned self] in self.now })

        func chunk(_ marker: UInt8, bytes: Int = 100, at elapsed: TimeInterval) {
            retention.submit(
                Data(repeating: marker, count: bytes),
                startElapsed: elapsed,
                canSend: { self.allowSending },
                send: { self.sent.append(Sent(startElapsed: $0.startElapsed, byteCount: $0.data.count, marker: $0.data[0])) }
            )
        }

        @discardableResult
        func connect(currentElapsed: TimeInterval = 0) -> OutboundAudioRetention.ReplayResult {
            sent.removeAll()
            return retention.replay(
                currentElapsed: currentElapsed,
                timing: { self.timings.append($0) },
                send: { self.sent.append(Sent(startElapsed: $0.startElapsed, byteCount: $0.data.count, marker: $0.data[0])) },
                goLive: { self.gateOpen = true }
            )
        }
    }

    func testChunksAreNotSentBeforeTheFirstConnection() {
        let harness = Harness()
        harness.chunk(1, at: 0)
        harness.chunk(2, at: 0.1)
        XCTAssertTrue(harness.sent.isEmpty)
        XCTAssertEqual(harness.retention.retainedByteCount, 200)
    }

    func testFirstConnectionReplaysAudioCapturedWhileConnectingAndThenGoesLive() {
        let harness = Harness()
        harness.chunk(1, at: 0)
        harness.chunk(2, at: 0.1)
        let result = harness.connect(currentElapsed: 0.2)
        XCTAssertEqual(harness.timings, [0])
        XCTAssertEqual(harness.sent.map(\.marker), [1, 2])
        XCTAssertEqual(result.replayedChunks, 2)
        XCTAssertTrue(harness.gateOpen)
        harness.chunk(3, at: 0.2)
        XCTAssertEqual(harness.sent.map(\.marker), [1, 2, 3])
    }

    func testConnectionWithNothingRetainedAnchorsTimingAtTheCurrentElapsedTime() {
        let harness = Harness()
        harness.connect(currentElapsed: 4.5)
        XCTAssertEqual(harness.timings, [4.5])
        XCTAssertTrue(harness.sent.isEmpty)
        harness.chunk(1, at: 4.5)
        XCTAssertEqual(harness.sent.map(\.marker), [1])
    }

    func testAcknowledgedAudioIsDroppedWholeChunksOnly() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.chunk(2, at: 0.1)
        harness.chunk(3, at: 0.2)
        harness.retention.acknowledge(connectionBytes: 150)
        XCTAssertEqual(harness.retention.retainedByteCount, 200)
        harness.retention.acknowledge(connectionBytes: 300)
        XCTAssertEqual(harness.retention.retainedByteCount, 0)
    }

    func testAnAcknowledgmentBeyondWhatWasSentIsClamped() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 9_999)
        XCTAssertEqual(harness.retention.retainedByteCount, 0)
        harness.allowSending = false
        harness.chunk(2, at: 0.1)
        harness.retention.acknowledge(connectionBytes: 9_999)
        XCTAssertEqual(harness.retention.retainedByteCount, 100, "A chunk that was never sent must survive an acknowledgment")
    }

    func testReconnectReplaysOnlyUnconfirmedAudioInOrderWithTimingAtTheFirstOfIt() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.chunk(2, at: 0.1)
        harness.retention.acknowledge(connectionBytes: 100)
        harness.chunk(3, at: 0.2)
        harness.chunk(4, at: 0.3)

        let result = harness.connect(currentElapsed: 0.4)
        XCTAssertEqual(harness.timings.last, 0.1)
        XCTAssertEqual(harness.sent.map(\.marker), [2, 3, 4])
        XCTAssertEqual(harness.sent.map(\.startElapsed), [0.1, 0.2, 0.3])
        XCTAssertEqual(result.replayedBytes, 300)
    }

    func testAcknowledgmentsAreCountedFromTheNewSocketAfterAReconnect() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 100)
        harness.chunk(2, at: 0.1)
        harness.chunk(3, at: 0.2)
        harness.connect()
        harness.retention.acknowledge(connectionBytes: 100)
        XCTAssertEqual(harness.retention.retainedByteCount, 100, "Only chunk 2 is confirmed on the new socket")
        harness.retention.acknowledge(connectionBytes: 200)
        XCTAssertEqual(harness.retention.retainedByteCount, 0)
    }

    func testAudioCapturedWhileSendingIsBlockedIsRetainedAndReplayedWithoutAGap() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 100)
        harness.allowSending = false
        harness.chunk(2, at: 0.1)
        harness.allowSending = true
        harness.chunk(3, at: 0.2)
        XCTAssertEqual(harness.sent.map(\.marker), [1], "Live sending stays off after a blocked chunk so the sent audio stays contiguous")
        XCTAssertFalse(harness.retention.isSendingLive)

        harness.connect()
        XCTAssertEqual(harness.sent.map(\.marker), [2, 3])
    }

    func testRetentionLimitDropsTheOldestAudioAndCountsIt() {
        let harness = Harness()
        harness.connect()
        harness.retention.acknowledge(connectionBytes: 0)
        harness.allowSending = false
        for index in 0..<120 {
            harness.chunk(UInt8(index % 250 + 1), at: Double(index) * 0.1)
        }
        XCTAssertEqual(harness.retention.retainedByteCount, 10_000)
        XCTAssertEqual(harness.retention.totalDiscardedBytes, 2_000)
        harness.allowSending = true
        harness.connect()
        XCTAssertEqual(harness.sent.first?.startElapsed ?? -1, 2.0, accuracy: 0.0001)
    }

    func testABackendThatNeverConfirmsIsNotReplayedFromAfterItsSocketDies() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.chunk(2, at: 0.1)
        let result = harness.connect(currentElapsed: 0.2)
        XCTAssertTrue(result.droppedUnconfirmedAudio)
        XCTAssertTrue(harness.sent.isEmpty, "Replaying could duplicate audio the old socket already delivered")
        XCTAssertEqual(harness.timings.last, 0.2)
        XCTAssertEqual(harness.retention.retainedByteCount, 0)
    }

    func testABackendThatNeverConfirmsOnlyKeepsAShortWindow() {
        let retention = OutboundAudioRetention(maxBytes: OutboundAudioRetention.defaultMaxBytes, uptime: { 0 })
        retention.replay(currentElapsed: 0, timing: { _ in }, send: { _ in }, goLive: {})
        let chunk = Data(repeating: 1, count: 3_200)
        for index in 0..<1_000 {
            retention.submit(chunk, startElapsed: Double(index) * 0.1, canSend: { true }, send: { _ in })
        }
        XCTAssertEqual(retention.retainedByteCount, OutboundAudioRetention.maxBytesWithoutConfirmation)
    }

    func testStallIsReportedOnlyAfterTheBackendHasConfirmedAudioAndThenGoesQuiet() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        XCTAssertFalse(harness.retention.isStalled(now: 1_000), "A backend that never confirmed anything cannot be judged stalled")

        harness.now = 1
        harness.retention.acknowledge(connectionBytes: 100)
        harness.chunk(2, at: 0.1)
        harness.now = 1 + OutboundAudioRetention.stalledAfterSeconds - 1
        XCTAssertFalse(harness.retention.isStalled())
        harness.now = 1 + OutboundAudioRetention.stalledAfterSeconds + 1
        XCTAssertTrue(harness.retention.isStalled())
    }

    func testProgressResetsTheStallClockAndAFullyConfirmedStreamIsNeverStalled() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 100)
        harness.chunk(2, at: 0.1)
        harness.chunk(3, at: 0.2)
        harness.now = 25
        harness.retention.acknowledge(connectionBytes: 200)
        harness.now = 50
        XCTAssertFalse(harness.retention.isStalled(), "Progress at t=25 means the oldest unconfirmed chunk is only 25 s old")
        harness.retention.acknowledge(connectionBytes: 300)
        harness.now = 500
        XCTAssertFalse(harness.retention.isStalled(), "Nothing is waiting for confirmation")
    }

    func testAnIdleLiveStreamIsNotStalled() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 100)
        harness.now = 1_000
        XCTAssertFalse(harness.retention.isStalled())
    }

    func testRestartingTheStallClockGivesTheBackendAFreshWindowAfterAPause() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 100)
        harness.chunk(2, at: 0.1)
        harness.now = 200
        XCTAssertTrue(harness.retention.isStalled(), "Without a restart, three minutes of pause look like a stalled backend")

        harness.retention.restartStallClock()
        XCTAssertFalse(harness.retention.isStalled(), "The backend gets a fresh window when the pause ends")
        harness.now = 200 + OutboundAudioRetention.stalledAfterSeconds + 1
        XCTAssertTrue(harness.retention.isStalled(), "A backend that stays quiet after the pause is still caught")
    }

    func testRestartingTheStallClockDoesNothingWhenNothingIsAwaitingConfirmation() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 100)
        harness.retention.restartStallClock()
        harness.now = 1_000
        XCTAssertFalse(harness.retention.isStalled())
    }

    func testAChunkHeldBackWhileLiveLeavesTheStreamStarvedUntilAReplayAndStarvationIsReportedAfterTheGracePeriod() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.acknowledge(connectionBytes: 100)
        XCTAssertFalse(harness.retention.isStarved(now: 1_000), "A live stream that sent everything is not starved")

        harness.allowSending = false
        harness.chunk(2, at: 0.1)
        XCTAssertFalse(harness.retention.isSendingLive, "A held-back chunk turns live sending off")
        harness.allowSending = true
        harness.chunk(3, at: 0.2)
        XCTAssertEqual(harness.sent.map(\.marker), [1], "Live sending stays off after the gate reopens, which keeps the sent audio contiguous")

        harness.now = OutboundAudioRetention.starvedAfterSeconds - 1
        XCTAssertFalse(harness.retention.isStarved())
        harness.now = OutboundAudioRetention.starvedAfterSeconds + 1
        XCTAssertTrue(harness.retention.isStarved())

        harness.connect()
        XCTAssertEqual(harness.sent.map(\.marker), [2, 3], "The replay sends everything held back, in order, and not the chunk the backend already confirmed")
        XCTAssertFalse(harness.retention.isStarved(), "The replay ends the starvation")
        harness.chunk(4, at: 0.3)
        XCTAssertEqual(harness.sent.map(\.marker), [2, 3, 4])
    }

    func testAStreamThatHasNotConnectedYetIsNotStarvedBeforeTheGracePeriodAndResetClearsIt() {
        let harness = Harness()
        harness.chunk(1, at: 0)
        XCTAssertFalse(harness.retention.isStarved(now: 5))
        XCTAssertTrue(harness.retention.isStarved(now: OutboundAudioRetention.starvedAfterSeconds + 1))
        harness.retention.reset()
        XCTAssertFalse(harness.retention.isStarved(now: 1_000))
    }

    func testResetForgetsEverything() {
        let harness = Harness()
        harness.connect()
        harness.chunk(1, at: 0)
        harness.retention.reset()
        XCTAssertEqual(harness.retention.retainedByteCount, 0)
        XCTAssertFalse(harness.retention.isSendingLive)
        harness.chunk(2, at: 5)
        XCTAssertEqual(harness.retention.retainedByteCount, 100)
        let result = harness.connect(currentElapsed: 6)
        XCTAssertFalse(result.droppedUnconfirmedAudio, "A fresh recording has no earlier socket to distrust")
        XCTAssertEqual(harness.sent.map(\.marker), [2])
    }

    func testEmptyChunksAreIgnored() {
        let harness = Harness()
        harness.connect()
        harness.retention.submit(Data(), startElapsed: 0, canSend: { true }, send: { _ in XCTFail("An empty chunk must not be sent") })
        XCTAssertEqual(harness.retention.retainedByteCount, 0)
    }

    func testAcknowledgmentMessageParsing() {
        XCTAssertEqual(OutboundAudioRetention.acknowledgedBytes(inMessage: #"{"type": "audio_ack", "bytes_received": 6400}"#), 6_400)
        XCTAssertEqual(OutboundAudioRetention.acknowledgedBytes(inMessage: #"{"bytes_received":0,"type":"audio_ack"}"#), 0)
        XCTAssertNil(OutboundAudioRetention.acknowledgedBytes(inMessage: #"{"type": "audio_ack"}"#))
        XCTAssertNil(OutboundAudioRetention.acknowledgedBytes(inMessage: #"{"type": "audio_ack", "bytes_received": -5}"#))
        XCTAssertNil(OutboundAudioRetention.acknowledgedBytes(inMessage: #"{"type": "transcript", "text": "audio_ack"}"#))
        XCTAssertNil(OutboundAudioRetention.acknowledgedBytes(inMessage: #"{"lines": [], "note": "\"audio_ack\""}"#))
        XCTAssertNil(OutboundAudioRetention.acknowledgedBytes(inMessage: "not json audio_ack"))
    }
}
