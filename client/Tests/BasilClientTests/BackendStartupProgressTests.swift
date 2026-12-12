import XCTest
@testable import BasilClient

final class BackendStartupProgressTests: XCTestCase {
    private func record(
        state: String = "starting",
        phase: String = "Database migration: agent tasks table",
        detail: String = "",
        pid: Int = 4242,
        startedAt: Double = 1_000_000,
        phaseStartedAt: Double = 1_000_020,
        updatedAt: Double = 1_000_030
    ) -> String {
        """
        schema=1
        pid=\(pid)
        state=\(state)
        phase=\(phase)
        detail=\(detail)
        started_at=\(startedAt)
        phase_started_at=\(phaseStartedAt)
        updated_at=\(updatedAt)

        """
    }

    func testAValidRecordIsParsedFieldByField() throws {
        let progress = try XCTUnwrap(BackendStartupProgress.parse(record()))

        XCTAssertEqual(progress.state, .starting)
        XCTAssertEqual(progress.phase, "Database migration: agent tasks table")
        XCTAssertEqual(progress.pid, 4242)
        XCTAssertEqual(progress.startedAt, Date(timeIntervalSince1970: 1_000_000))
        XCTAssertEqual(progress.phaseStartedAt, Date(timeIntervalSince1970: 1_000_020))
        XCTAssertEqual(progress.updatedAt, Date(timeIntervalSince1970: 1_000_030))
    }

    func testAValueThatContainsAnEqualsSignKeepsItsWholeText() throws {
        let progress = try XCTUnwrap(BackendStartupProgress.parse(record(state: "failed", detail: "OperationalError: code=5 database is locked")))

        XCTAssertEqual(progress.detail, "OperationalError: code=5 database is locked")
    }

    func testAnUnknownStateOrMissingTimeIsNotARecord() {
        XCTAssertNil(BackendStartupProgress.parse(record(state: "paused")))
        XCTAssertNil(BackendStartupProgress.parse("state=starting\nphase=x\n"))
        XCTAssertNil(BackendStartupProgress.parse(""))
        XCTAssertNil(BackendStartupProgress.parse("not a record at all"))
    }

    func testAMissingFileIsNilAndNotAnError() {
        let missing = FileManager.default.temporaryDirectory.appendingPathComponent("no-such-progress-\(UUID().uuidString).txt")

        XCTAssertNil(BackendStartupProgress.read(at: missing))
    }

    func testARecordIsReadFromDisk() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("progress-\(UUID().uuidString).txt")
        try record(phase: "Opening the database").write(to: url, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: url) }

        XCTAssertEqual(BackendStartupProgress.read(at: url)?.phase, "Opening the database")
    }

    func testARecordBelongsToALaunchOnlyWhenItBeganAtOrAfterIt() throws {
        let progress = try XCTUnwrap(BackendStartupProgress.parse(record(startedAt: 1_000_000)))

        XCTAssertTrue(progress.belongsToLaunch(startedAfter: Date(timeIntervalSince1970: 999_990)))
        XCTAssertTrue(progress.belongsToLaunch(startedAfter: Date(timeIntervalSince1970: 1_000_001)), "Within the slack for clock readings of one launch")
        XCTAssertFalse(progress.belongsToLaunch(startedAfter: Date(timeIntervalSince1970: 1_000_010)), "A record from an earlier run")
    }

    func testTheHeartbeatAgeIsMeasuredFromTheLastUpdate() throws {
        let progress = try XCTUnwrap(BackendStartupProgress.parse(record(updatedAt: 1_000_030)))

        XCTAssertEqual(progress.heartbeatAge(now: Date(timeIntervalSince1970: 1_000_045)), 15, accuracy: 0.001)
    }

    func testTheMessagesNameTheStepAndTheReason() throws {
        let starting = try XCTUnwrap(BackendStartupProgress.parse(record(phase: "Opening the database")))
        let failed = try XCTUnwrap(BackendStartupProgress.parse(record(state: "failed", phase: "Database housekeeping", detail: "disk is full")))
        let silent = try XCTUnwrap(BackendStartupProgress.parse(record(phase: "")))

        XCTAssertEqual(starting.startingMessage, "Starting Basil. Opening the database")
        XCTAssertEqual(silent.startingMessage, "Starting Basil...")
        XCTAssertEqual(failed.failureReason, "the backend reported a failure during 'Database housekeeping': disk is full")
        XCTAssertEqual(starting.stalledReason, "the backend stopped responding during 'Opening the database'")
        XCTAssertTrue(BackendStartupProgress.failureMessage(reason: "x").contains("could not start"))
    }
}
