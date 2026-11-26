import XCTest
@testable import BasilClient

/// Proves when the native monitor offers a restart of a frozen backend and when it restarts it without asking: never during start-up, never for a backend that keeps answering between failures, an offer once per streak after the offer threshold, an automatic restart after the restart threshold, and a rationed number of automatic restarts so a backend that crashes on start is not restarted forever.
final class BackendResponsivenessTrackerTests: XCTestCase {
    private func makeTracker(maxAutomaticRestarts: Int = 3) -> BackendResponsivenessTracker {
        BackendResponsivenessTracker(
            offerAfterSeconds: 15,
            restartAfterSeconds: 60,
            reofferAfterSeconds: 300,
            maxAutomaticRestarts: maxAutomaticRestarts,
            automaticRestartWindowSeconds: 600
        )
    }

    private func makeHealthyTracker(maxAutomaticRestarts: Int = 3) -> BackendResponsivenessTracker {
        var tracker = makeTracker(maxAutomaticRestarts: maxAutomaticRestarts)
        _ = tracker.record(isHealthy: true, now: 0)
        return tracker
    }

    func testFailuresBeforeTheBackendHasEverAnsweredNeverActOnTheBackend() {
        var tracker = makeTracker()
        for second in stride(from: 0.0, through: 600.0, by: 5.0) {
            XCTAssertNil(tracker.record(isHealthy: false, now: second))
        }
    }

    func testAHealthyBackendNeverActs() {
        var tracker = makeTracker()
        for second in stride(from: 0.0, through: 600.0, by: 5.0) {
            XCTAssertNil(tracker.record(isHealthy: true, now: second))
        }
    }

    func testOffersARestartAfterFifteenSecondsAndRestartsAutomaticallyAfterAMinute() {
        var tracker = makeHealthyTracker()
        XCTAssertNil(tracker.record(isHealthy: false, now: 10))
        XCTAssertNil(tracker.record(isHealthy: false, now: 24.9))
        XCTAssertEqual(tracker.record(isHealthy: false, now: 25), .offerRestart(unresponsiveSeconds: 15))
        XCTAssertNil(tracker.record(isHealthy: false, now: 30), "One offer per streak")
        XCTAssertNil(tracker.record(isHealthy: false, now: 69.9))
        XCTAssertEqual(tracker.record(isHealthy: false, now: 70), .restartAutomatically(unresponsiveSeconds: 60))
    }

    func testAutomaticRestartIsReportedEvenWhenNoOfferWasMadeFirst() {
        var tracker = makeHealthyTracker()
        _ = tracker.record(isHealthy: false, now: 10)
        XCTAssertEqual(tracker.record(isHealthy: false, now: 200), .restartAutomatically(unresponsiveSeconds: 190), "A long gap between probes, such as after the Mac slept, still restarts once")
    }

    func testOneSuccessfulProbeClearsTheStreak() {
        var tracker = makeHealthyTracker()
        XCTAssertNil(tracker.record(isHealthy: false, now: 10))
        XCTAssertNil(tracker.record(isHealthy: false, now: 20))
        XCTAssertNil(tracker.record(isHealthy: true, now: 66))
        XCTAssertNil(tracker.record(isHealthy: false, now: 70))
        XCTAssertNil(tracker.record(isHealthy: false, now: 84))
        XCTAssertEqual(tracker.record(isHealthy: false, now: 85), .offerRestart(unresponsiveSeconds: 15))
    }

    func testAnAnswerAfterAnOfferReportsRecoveryOnceAndStartsAFreshStreak() {
        var tracker = makeHealthyTracker()
        _ = tracker.record(isHealthy: false, now: 10)
        XCTAssertEqual(tracker.record(isHealthy: false, now: 25), .offerRestart(unresponsiveSeconds: 15))
        XCTAssertEqual(tracker.record(isHealthy: true, now: 30), .recoveredAfterOffer)
        XCTAssertNil(tracker.record(isHealthy: true, now: 35))
        XCTAssertNil(tracker.record(isHealthy: false, now: 40))
        XCTAssertNil(tracker.record(isHealthy: false, now: 54))
        XCTAssertEqual(tracker.record(isHealthy: false, now: 55), .offerRestart(unresponsiveSeconds: 15))
    }

    func testClearStreakAfterARestartStartsAFreshStreakAndForgetsTheOffer() {
        var tracker = makeHealthyTracker()
        _ = tracker.record(isHealthy: false, now: 10)
        XCTAssertEqual(tracker.record(isHealthy: false, now: 70), .restartAutomatically(unresponsiveSeconds: 60))
        tracker.clearStreak()
        XCTAssertNil(tracker.record(isHealthy: false, now: 100))
        XCTAssertNil(tracker.record(isHealthy: false, now: 114))
        XCTAssertEqual(tracker.record(isHealthy: false, now: 115), .offerRestart(unresponsiveSeconds: 15))
    }

    func testClearStreakDoesNotReportRecoveryForTheClearedOffer() {
        var tracker = makeHealthyTracker()
        _ = tracker.record(isHealthy: false, now: 10)
        _ = tracker.record(isHealthy: false, now: 25)
        tracker.clearStreak()
        XCTAssertNil(tracker.record(isHealthy: true, now: 80))
    }

    func testAutomaticRestartsAreRationedAndTheTrackerFallsBackToOffers() {
        var tracker = makeHealthyTracker(maxAutomaticRestarts: 2)
        var now = 10.0
        for _ in 0..<2 {
            _ = tracker.record(isHealthy: false, now: now)
            XCTAssertEqual(tracker.record(isHealthy: false, now: now + 60), .restartAutomatically(unresponsiveSeconds: 60))
            tracker.clearStreak()
            now += 100
        }
        _ = tracker.record(isHealthy: false, now: now)
        XCTAssertEqual(tracker.record(isHealthy: false, now: now + 15), .offerRestart(unresponsiveSeconds: 15))
        XCTAssertNil(tracker.record(isHealthy: false, now: now + 60), "The allowance is used up, so a long streak only keeps the offer")
        XCTAssertFalse(tracker.automaticRestartIsAllowed(at: now + 60))
    }

    func testTheAutomaticRestartAllowanceRecoversAfterTheWindow() {
        var tracker = makeHealthyTracker(maxAutomaticRestarts: 1)
        _ = tracker.record(isHealthy: false, now: 10)
        XCTAssertEqual(tracker.record(isHealthy: false, now: 70), .restartAutomatically(unresponsiveSeconds: 60))
        tracker.clearStreak()
        XCTAssertFalse(tracker.automaticRestartIsAllowed(at: 100))
        XCTAssertTrue(tracker.automaticRestartIsAllowed(at: 70 + 600))
        _ = tracker.record(isHealthy: false, now: 700)
        XCTAssertEqual(tracker.record(isHealthy: false, now: 760), .restartAutomatically(unresponsiveSeconds: 60))
    }
}
