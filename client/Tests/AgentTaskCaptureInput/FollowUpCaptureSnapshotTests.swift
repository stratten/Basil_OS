import Combine
import XCTest
@testable import BasilClient

@MainActor
final class FollowUpCaptureSnapshotTests: XCTestCase {
    private var capture: AgentTaskCaptureViewModel!
    private var snapshots: [AgentTaskFollowUpCaptureSnapshot] = []
    private var subscription: AnyCancellable?

    override func setUp() async throws {
        capture = AgentTaskCaptureViewModel(rootTaskId: "root", previousTaskId: "root")
        snapshots = []
        subscription = capture.followUpCaptureSnapshots.sink { [weak self] in self?.snapshots.append($0) }
    }

    override func tearDown() async throws {
        subscription?.cancel()
        subscription = nil
        capture = nil
    }

    func testStartsWithNoWordsNoLevelAndNoCountdown() throws {
        let first = try XCTUnwrap(snapshots.first)
        XCTAssertEqual(first.words, "")
        XCTAssertEqual(first.audioLevel, 0)
        XCTAssertEqual(first.silenceSecondsRemaining, 0)
    }

    func testReportsTheCountdownOnlyWhileTheBackendIsCounting() throws {
        capture.silenceDetectionActive = true
        capture.silenceRemaining = 1.5
        XCTAssertEqual(try XCTUnwrap(snapshots.last).silenceSecondsRemaining, 1.5)

        // The speaker resumed: the backend turns the countdown off, but the last remaining value lingers on the view model.
        capture.silenceDetectionActive = false
        XCTAssertEqual(capture.silenceRemaining, 1.5)
        XCTAssertEqual(try XCTUnwrap(snapshots.last).silenceSecondsRemaining, 0)
    }

    func testNeverReportsANegativeCountdown() throws {
        capture.silenceDetectionActive = true
        capture.silenceRemaining = -0.2
        XCTAssertEqual(try XCTUnwrap(snapshots.last).silenceSecondsRemaining, 0)
    }

    func testEveryMessageCarriesTheLatestWordsLevelAndCountdownTogether() throws {
        capture.wordsDetected = ["schedule", "a", "meeting"]
        capture.audioLevel = 0.4
        capture.silenceDetectionActive = true
        capture.silenceRemaining = 2.0

        let latest = try XCTUnwrap(snapshots.last)
        XCTAssertEqual(latest.words, "schedule a meeting")
        XCTAssertEqual(latest.audioLevel, 0.4)
        XCTAssertEqual(latest.silenceSecondsRemaining, 2.0)

        capture.audioLevel = 0.1
        let afterLevelChange = try XCTUnwrap(snapshots.last)
        XCTAssertEqual(afterLevelChange.words, "schedule a meeting")
        XCTAssertEqual(afterLevelChange.silenceSecondsRemaining, 2.0)
    }
}
