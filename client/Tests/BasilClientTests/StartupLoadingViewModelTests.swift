import XCTest
@testable import BasilClient

@MainActor
final class StartupLoadingViewModelTests: XCTestCase {
    func testAutomaticCompletionWaitsUntilDrawnInAndTheMinimumHold() async {
        let viewModel = StartupLoadingViewModel(minimumVisibleDuration: 0.05)
        var completed = false
        viewModel.onCompletion { completed = true }

        viewModel.complete()
        XCTAssertFalse(completed)

        viewModel.markDrawnIn()
        XCTAssertFalse(completed)

        try? await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertTrue(completed)
    }

    func testImmediateCompletionDoesNotWaitForTheHold() {
        let viewModel = StartupLoadingViewModel(minimumVisibleDuration: 2)
        var completed = false
        viewModel.onCompletion { completed = true }

        viewModel.complete(immediately: true)

        XCTAssertTrue(completed)
    }

    private func startedViewModel() -> (StartupLoadingViewModel, Date) {
        let viewModel = StartupLoadingViewModel(minimumVisibleDuration: 0, slowStartLimitSeconds: 120, slowStartRecheckSeconds: 3600)
        let start = Date(timeIntervalSince1970: 1_000_000)
        viewModel.markStarted(at: start)
        return (viewModel, start)
    }

    func testTheFailsafeHidesTheWindowAtOnceWhenTheBackendAnsweredButNeverFinishedStarting() {
        let (viewModel, start) = startedViewModel()
        var completed = false
        viewModel.onCompletion { completed = true }
        viewModel.noteBackendReached()

        viewModel.evaluateFailsafe(now: start.addingTimeInterval(15))

        XCTAssertTrue(completed)
    }

    func testAPendingBackendKeepsTheWindowUpWithAStillStartingMessage() {
        let (viewModel, start) = startedViewModel()
        var completed = false
        var messages: [String] = []
        viewModel.onCompletion { completed = true }
        viewModel.onStatusChange { messages.append($0) }

        viewModel.evaluateFailsafe(now: start.addingTimeInterval(15))
        viewModel.evaluateFailsafe(now: start.addingTimeInterval(60))

        XCTAssertFalse(completed)
        XCTAssertEqual(viewModel.currentMessage, StartupLoadingViewModel.slowStartMessage)
        XCTAssertEqual(messages, [StartupLoadingViewModel.slowStartMessage], "The message is published once, not on every recheck")
    }

    func testABackendThatNeverAnswersIsHiddenAtTheLimit() {
        let (viewModel, start) = startedViewModel()
        var completed = false
        viewModel.onCompletion { completed = true }

        viewModel.evaluateFailsafe(now: start.addingTimeInterval(119))
        XCTAssertFalse(completed)

        viewModel.evaluateFailsafe(now: start.addingTimeInterval(120))
        XCTAssertTrue(completed)
    }

    func testABackendThatAnswersWhileTheWindowIsStillUpEndsTheWaitAtTheNextCheck() {
        let (viewModel, start) = startedViewModel()
        var completed = false
        viewModel.onCompletion { completed = true }

        viewModel.evaluateFailsafe(now: start.addingTimeInterval(20))
        XCTAssertFalse(completed)

        viewModel.noteBackendReached()
        viewModel.evaluateFailsafe(now: start.addingTimeInterval(25))
        XCTAssertTrue(completed)
    }

    func testTheFailsafeDoesNothingBeforeMonitoringStartsOrAfterItStops() {
        let viewModel = StartupLoadingViewModel(minimumVisibleDuration: 0)
        var completed = false
        viewModel.onCompletion { completed = true }

        viewModel.evaluateFailsafe(now: Date())
        XCTAssertFalse(completed, "Not started yet")

        viewModel.markStarted(at: Date(timeIntervalSince1970: 1))
        viewModel.stopMonitoring()
        viewModel.evaluateFailsafe(now: Date())
        XCTAssertFalse(completed, "Stopped")
    }

    // MARK: - Backend startup progress

    private func startingRecord(
        phase: String = "Database migration: agent tasks table",
        state: BackendStartupProgress.State = .starting,
        detail: String = "",
        startedAt: Date,
        updatedAt: Date
    ) -> BackendStartupProgress {
        BackendStartupProgress(
            state: state,
            phase: phase,
            detail: detail,
            pid: 4242,
            startedAt: startedAt,
            phaseStartedAt: startedAt,
            updatedAt: updatedAt
        )
    }

    private func progressViewModel(_ provider: @escaping () -> BackendStartupProgress?) -> (StartupLoadingViewModel, Date) {
        let viewModel = StartupLoadingViewModel(minimumVisibleDuration: 0, slowStartLimitSeconds: 120, slowStartRecheckSeconds: 3600, progressProvider: provider)
        let start = Date(timeIntervalSince1970: 1_000_000)
        viewModel.markStarted(at: start)
        return (viewModel, start)
    }

    func testTheWindowShowsTheStepTheBackendReports() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        let (viewModel, _) = progressViewModel { self.startingRecord(phase: "Opening the database", startedAt: start.addingTimeInterval(1), updatedAt: start.addingTimeInterval(9)) }
        var messages: [String] = []
        viewModel.onStatusChange { messages.append($0) }

        viewModel.evaluateStartupProgress(now: start.addingTimeInterval(10))
        viewModel.evaluateStartupProgress(now: start.addingTimeInterval(10))

        XCTAssertEqual(viewModel.currentMessage, "Starting Basil. Opening the database")
        XCTAssertEqual(messages, ["Starting Basil. Opening the database"], "Published once, not on every poll")
        XCTAssertTrue(viewModel.backendIsReportingProgress)
    }

    func testABackendThatKeepsReportingProgressIsNeverHiddenAtTheOldLimit() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        var updatedAt = start.addingTimeInterval(1)
        let (viewModel, _) = progressViewModel { self.startingRecord(startedAt: start.addingTimeInterval(1), updatedAt: updatedAt) }
        var completed = false
        viewModel.onCompletion { completed = true }

        for seconds in stride(from: 15.0, through: 600.0, by: 5.0) {
            updatedAt = start.addingTimeInterval(seconds)
            viewModel.evaluateFailsafe(now: start.addingTimeInterval(seconds))
        }

        XCTAssertFalse(completed, "Ten minutes of live progress is a slow start, not a failure")
        XCTAssertNil(viewModel.failureReason)
        XCTAssertEqual(viewModel.currentMessage, "Starting Basil. Database migration: agent tasks table", "The slow-start text does not replace the real step")
    }

    func testAHeartbeatThatStoppedIsReportedAsAFailureAndTheWindowStaysUp() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        let (viewModel, _) = progressViewModel { self.startingRecord(phase: "Database housekeeping", startedAt: start.addingTimeInterval(1), updatedAt: start.addingTimeInterval(20)) }
        var completed = false
        var failures: [String] = []
        viewModel.onCompletion { completed = true }
        viewModel.onFailure { failures.append($0) }

        viewModel.evaluateFailsafe(now: start.addingTimeInterval(80))
        viewModel.evaluateFailsafe(now: start.addingTimeInterval(500))

        XCTAssertEqual(failures, ["the backend stopped responding during 'Database housekeeping'"], "Reported once")
        XCTAssertFalse(completed, "The window stays up with the reason until the person closes it")
        XCTAssertTrue(viewModel.currentMessage.contains("could not start its backend"))
        XCTAssertTrue(viewModel.currentMessage.contains("Database housekeeping"))
    }

    func testAFailureTheBackendReportsIsShownWithItsReason() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        let (viewModel, _) = progressViewModel {
            self.startingRecord(phase: "Opening the database", state: .failed, detail: "disk is full", startedAt: start.addingTimeInterval(1), updatedAt: start.addingTimeInterval(5))
        }
        var failures: [String] = []
        viewModel.onFailure { failures.append($0) }

        viewModel.evaluateStartupProgress(now: start.addingTimeInterval(6))

        XCTAssertEqual(failures, ["the backend reported a failure during 'Opening the database': disk is full"])
        XCTAssertTrue(viewModel.currentMessage.contains("disk is full"))
    }

    func testARecordFromAnEarlierRunIsIgnored() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        let (viewModel, _) = progressViewModel { self.startingRecord(state: .failed, detail: "last week's failure", startedAt: start.addingTimeInterval(-86_400), updatedAt: start.addingTimeInterval(-86_300)) }
        var failures: [String] = []
        viewModel.onFailure { failures.append($0) }

        viewModel.evaluateStartupProgress(now: start.addingTimeInterval(10))

        XCTAssertTrue(failures.isEmpty)
        XCTAssertNil(viewModel.failureReason)
        XCTAssertFalse(viewModel.backendIsReportingProgress)
        XCTAssertEqual(viewModel.currentMessage, "Starting Basil...")
    }

    func testAReadyBackendNoLongerHoldsTheWindowOrChangesItsText() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        let (viewModel, _) = progressViewModel { self.startingRecord(phase: "Ready", state: .ready, startedAt: start.addingTimeInterval(1), updatedAt: start.addingTimeInterval(8)) }
        var completed = false
        viewModel.onCompletion { completed = true }

        viewModel.evaluateFailsafe(now: start.addingTimeInterval(130))

        XCTAssertTrue(completed, "With no live progress the old limit applies as before")
        XCTAssertEqual(viewModel.currentMessage, "Starting Basil...")
    }

    func testNoProgressSourceBehavesExactlyAsBefore() {
        let (viewModel, start) = startedViewModel()

        viewModel.evaluateStartupProgress(now: start.addingTimeInterval(10))

        XCTAssertFalse(viewModel.backendIsReportingProgress)
        XCTAssertNil(viewModel.failureReason)
    }

    @MainActor
    func testTheFailureDialogIsNotShownTwiceForOneFailure() {
        let presenter = BackendStartFailurePresenter()
        let now = Date(timeIntervalSince1970: 1_000_000)

        XCTAssertTrue(presenter.claimPresentation(now: now))
        XCTAssertFalse(presenter.claimPresentation(now: now.addingTimeInterval(1)), "One is already open")

        presenter.finishPresentation()
        XCTAssertFalse(presenter.claimPresentation(now: now.addingTimeInterval(30)), "The same failure noticed by the other path a moment later")
        XCTAssertTrue(presenter.claimPresentation(now: now.addingTimeInterval(BackendStartFailurePresenter.repeatSuppressionSeconds + 1)), "A later failure is shown")
    }
}
