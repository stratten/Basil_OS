import XCTest
@testable import BasilClient

final class ReconnectBackoffPolicyTests: XCTestCase {
    func testDelaySequenceUsesExponentialBackoffAndCapsAtTenSeconds() {
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 1), 1)
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 2), 2)
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 3), 4)
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 4), 8)
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 5), 10)
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 6), 10)
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 200), 10)
    }

    func testNonPositiveAttemptsDoNotDelay() {
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: 0), 0)
        XCTAssertEqual(ReconnectBackoffPolicy.delaySeconds(forAttempt: -1), 0)
    }

    func testGiveUpStartsAtMaximumAttempt() {
        XCTAssertFalse(ReconnectBackoffPolicy.shouldGiveUp(afterAttempt: 6))
        XCTAssertFalse(ReconnectBackoffPolicy.shouldGiveUp(afterAttempt: ReconnectBackoffPolicy.maxAttempts - 1))
        XCTAssertTrue(ReconnectBackoffPolicy.shouldGiveUp(afterAttempt: ReconnectBackoffPolicy.maxAttempts))
        XCTAssertTrue(ReconnectBackoffPolicy.shouldGiveUp(afterAttempt: ReconnectBackoffPolicy.maxAttempts + 1))
    }

    func testTheRetryBudgetIsAboutAnHourOfWaiting() {
        let waited = (1..<ReconnectBackoffPolicy.maxAttempts).reduce(0.0) { $0 + ReconnectBackoffPolicy.delaySeconds(forAttempt: $1) }
        XCTAssertEqual(waited, 15 + 355 * 10, accuracy: 0.001)
        XCTAssertGreaterThan(waited, 3_000)
        XCTAssertLessThan(waited, 4_000)
    }
}
