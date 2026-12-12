import XCTest
@testable import BasilClient

@MainActor
final class BoardActivityPublisherTests: XCTestCase {
    private var emitted: [[String: Any]] = []

    override func setUp() {
        super.setUp()
        emitted = []
        resetCoordinators()
    }

    override func tearDown() {
        resetCoordinators()
        super.tearDown()
    }

    private func resetCoordinators() {
        AgentTaskResultPresentationCoordinator.shared.resetForTesting()
        MeetingPresentationCoordinator.shared.resetForTesting()
        ConversationPresentationCoordinator.shared.resetForTesting()
    }

    /// A coordinator whose session starts no model loading, history fetch or audio work, so its view model stays exactly as a test sets it.
    private static func makeCoordinator() -> MeetingSessionCoordinator {
        MeetingSessionCoordinator(initializationOperations: MeetingSessionInitializationOperations(
            loadMeetingHistory: { _ in },
            initialize: { _ in },
            loadAvailableModels: { _ in },
            loadAnalysisModels: { _ in }
        ))
    }

    private func makePublisher() -> (BoardActivityPublisher, MeetingSessionCoordinator) {
        let coordinator = Self.makeCoordinator()
        let publisher = BoardActivityPublisher(
            emit: { [weak self] name, payload in
                XCTAssertEqual(name, "onBoardActivityChanged")
                self?.emitted.append(payload)
            },
            meetingSessionCoordinatorProvider: { coordinator }
        )
        return (publisher, coordinator)
    }

    /// Lets the publisher's scheduled publish run.
    private func flush() async {
        for _ in 0..<5 { await Task.yield() }
    }

    private func standaloneVisible(_ payload: [String: Any]) -> [String: Bool] {
        payload["standaloneVisible"] as? [String: Bool] ?? [:]
    }

    func testStartPublishesTheCurrentActivityOnce() {
        let (publisher, _) = makePublisher()

        publisher.start()
        publisher.start()

        XCTAssertEqual(emitted.count, 1)
        XCTAssertEqual(standaloneVisible(emitted[0]), ["agentTasks": false, "meetings": false, "chats": false])
        XCTAssertEqual(emitted[0]["meeting"] as? String, "idle")
        XCTAssertEqual(emitted[0]["detachedAgentRootIds"] as? [String], [])
        publisher.stop()
    }

    func testStandaloneWindowsComingAndGoingArePublishedForEachCapability() async {
        let (publisher, _) = makePublisher()
        publisher.start()

        AgentTaskResultPresentationCoordinator.shared.standaloneDidBecomeVisible()
        MeetingPresentationCoordinator.shared.standaloneDidBecomeVisible()
        ConversationPresentationCoordinator.shared.standaloneDidBecomeVisible()
        await flush()

        XCTAssertEqual(standaloneVisible(emitted.last ?? [:]), ["agentTasks": true, "meetings": true, "chats": true])

        MeetingPresentationCoordinator.shared.standaloneDidDismiss()
        await flush()

        XCTAssertEqual(standaloneVisible(emitted.last ?? [:]), ["agentTasks": true, "meetings": false, "chats": true])
        publisher.stop()
    }

    func testChangesThatDoNotChangeTheSnapshotAreNotRepublished() async {
        let (publisher, _) = makePublisher()
        publisher.start()
        let before = emitted.count

        MeetingPresentationCoordinator.shared.registerBoardVisible()
        MeetingPresentationCoordinator.shared.unregisterBoardVisible()
        await flush()

        XCTAssertEqual(emitted.count, before)
        publisher.stop()
    }

    func testDetachedAgentTaskRootsArePublishedSortedAndOnlyWhenTheyChange() async {
        let (publisher, _) = makePublisher()
        publisher.start()

        publisher.updateDetachedRoots(["root-b", "root-a"])
        await flush()
        XCTAssertEqual(emitted.last?["detachedAgentRootIds"] as? [String], ["root-a", "root-b"])
        let count = emitted.count

        publisher.updateDetachedRoots(["root-a", "root-b"])
        await flush()
        XCTAssertEqual(emitted.count, count)

        publisher.updateDetachedRoots([])
        await flush()
        XCTAssertEqual(emitted.last?["detachedAgentRootIds"] as? [String], [])
        publisher.stop()
    }

    func testTheMeetingStateFollowsTheSharedSessionThroughRecordingPauseAndProcessing() async throws {
        let (publisher, coordinator) = makePublisher()
        publisher.start()
        let token = coordinator.attachWebPresentation(sink: { _ in }, meterSink: { _ in })
        let model = try XCTUnwrap(coordinator.viewModel)
        // A fresh session is loading its models, which the Notetaker draws as processing.
        model.transcriptionState = .idle
        await flush()
        XCTAssertEqual(emitted.last?["meeting"] as? String, "idle")

        model.isRecording = true
        await flush()
        XCTAssertEqual(emitted.last?["meeting"] as? String, "recording")

        model.isCapturePaused = true
        await flush()
        XCTAssertEqual(emitted.last?["meeting"] as? String, "paused")

        model.isCapturePaused = false
        model.isRecording = false
        model.isPostProcessing = true
        await flush()
        XCTAssertEqual(emitted.last?["meeting"] as? String, "processing")

        model.isPostProcessing = false
        await flush()
        XCTAssertEqual(emitted.last?["meeting"] as? String, "idle")

        publisher.stop()
        coordinator.detachPresentation(token)
    }

    func testTheMeetingStateReturnsToIdleWhenTheSessionIsTornDown() async throws {
        let (publisher, coordinator) = makePublisher()
        publisher.start()
        let token = coordinator.attachWebPresentation(sink: { _ in }, meterSink: { _ in })
        await flush()
        XCTAssertEqual(emitted.last?["meeting"] as? String, "processing")

        coordinator.detachPresentation(token)
        await flush()

        XCTAssertNil(coordinator.viewModel)
        XCTAssertEqual(emitted.last?["meeting"] as? String, "idle")
        publisher.stop()
    }

    func testRepublishSendsTheSnapshotAgainForAPageThatReloaded() {
        let (publisher, _) = makePublisher()
        publisher.start()

        publisher.republish()

        XCTAssertEqual(emitted.count, 2)
        publisher.stop()
    }

    // MARK: - Keeping a recording alive across a tab switch

    private func busySession() throws -> (BoardActivityPublisher, MeetingSessionCoordinator, MeetingPresentationToken, LiveTranscriptionViewModel) {
        let (publisher, coordinator) = makePublisher()
        publisher.start()
        let hostToken = coordinator.attachWebPresentation(sink: { _ in }, meterSink: { _ in })
        let model = try XCTUnwrap(coordinator.viewModel)
        model.isPostProcessing = true
        return (publisher, coordinator, hostToken, model)
    }

    func testLeavingTheNotetakerTabWhileThereIsWorkKeepsTheSessionAlive() throws {
        let (publisher, coordinator, hostToken, model) = try busySession()

        publisher.retainMeetingSessionIfBusy()
        coordinator.detachPresentation(hostToken)

        XCTAssertTrue(publisher.isRetainingMeetingSession)
        XCTAssertTrue(coordinator.viewModel === model)

        model.isPostProcessing = false
        publisher.stop()
        XCTAssertNil(coordinator.viewModel)
    }

    func testLeavingTheNotetakerTabWhileIdleLetsTheSessionGo() throws {
        let (publisher, coordinator) = makePublisher()
        publisher.start()
        let hostToken = coordinator.attachWebPresentation(sink: { _ in }, meterSink: { _ in })

        publisher.retainMeetingSessionIfBusy()
        coordinator.detachPresentation(hostToken)

        XCTAssertFalse(publisher.isRetainingMeetingSession)
        XCTAssertNil(coordinator.viewModel)
        publisher.stop()
    }

    func testLoadingModelsAloneIsNotWorthKeepingTheSessionFor() throws {
        let (publisher, coordinator) = makePublisher()
        publisher.start()
        let hostToken = coordinator.attachWebPresentation(sink: { _ in }, meterSink: { _ in })
        XCTAssertEqual(coordinator.viewModel?.transcriptionState, .loadingModels)

        publisher.retainMeetingSessionIfBusy()
        coordinator.detachPresentation(hostToken)

        XCTAssertNil(coordinator.viewModel)
        publisher.stop()
    }

    func testTheRetainedSessionIsReleasedWhenTheWorkEnds() async throws {
        let (publisher, coordinator, hostToken, model) = try busySession()
        publisher.retainMeetingSessionIfBusy()
        coordinator.detachPresentation(hostToken)

        model.isPostProcessing = false
        await flush()

        XCTAssertFalse(publisher.isRetainingMeetingSession)
        XCTAssertNil(coordinator.viewModel)
        publisher.stop()
    }

    func testTheStandaloneWindowTakingOverReleasesTheRetainedSessionWithoutEndingItsOwn() async throws {
        let (publisher, coordinator, hostToken, model) = try busySession()
        publisher.retainMeetingSessionIfBusy()
        coordinator.detachPresentation(hostToken)
        let standaloneToken = coordinator.attachWebPresentation(sink: { _ in }, meterSink: { _ in })

        MeetingPresentationCoordinator.shared.standaloneDidBecomeVisible()
        await flush()

        XCTAssertFalse(publisher.isRetainingMeetingSession)
        XCTAssertTrue(coordinator.viewModel === model)

        model.isPostProcessing = false
        coordinator.detachPresentation(standaloneToken)
        XCTAssertNil(coordinator.viewModel)
        publisher.stop()
    }

    func testNothingIsRetainedWhileTheStandaloneWindowIsVisible() throws {
        let (publisher, coordinator, hostToken, model) = try busySession()
        MeetingPresentationCoordinator.shared.standaloneDidBecomeVisible()

        publisher.retainMeetingSessionIfBusy()

        XCTAssertFalse(publisher.isRetainingMeetingSession)
        model.isPostProcessing = false
        coordinator.detachPresentation(hostToken)
        publisher.stop()
    }

    func testStoppingThePublisherReleasesTheRetainedSession() throws {
        let (publisher, coordinator, hostToken, model) = try busySession()
        publisher.retainMeetingSessionIfBusy()
        coordinator.detachPresentation(hostToken)
        model.isPostProcessing = false

        publisher.stop()

        XCTAssertFalse(publisher.isRetainingMeetingSession)
        XCTAssertNil(coordinator.viewModel)
    }

    // MARK: - Through the Board web view

    func testTheBoardStartsOneActivityPublisherForTheMainWindowOnly() {
        let main = BasilBoardWebView()
        let detached = BasilBoardWebView(detachedTabId: "todos")

        main.startBoardActivityPublisherIfNeeded()
        detached.startBoardActivityPublisherIfNeeded()

        XCTAssertNotNil(main.boardActivityPublisher)
        XCTAssertNil(detached.boardActivityPublisher)
        main.tearDown()
        XCTAssertNil(main.boardActivityPublisher)
    }

    func testLeavingTheNotetakerTabInTheBoardKeepsABusySessionAndClosingTheBoardEndsIt() throws {
        let coordinator = Self.makeCoordinator()
        let webView = BasilBoardWebView()
        webView.meetingSessionCoordinatorProvider = { coordinator }
        webView.startBoardActivityPublisherIfNeeded()
        webView.handleMessage(name: "basilBoardBridge", body: ["type": "activateBoardMeetingsSurface"])
        let model = try XCTUnwrap(coordinator.viewModel)
        model.isPostProcessing = true

        webView.handleMessage(name: "basilBoardBridge", body: ["type": "deactivateBoardMeetingsSurface"])

        XCTAssertNil(webView.meetingAssistantEmbeddedHost)
        XCTAssertTrue(coordinator.viewModel === model)

        model.isPostProcessing = false
        webView.tearDown()
        XCTAssertNil(coordinator.viewModel)
    }

    func testLeavingTheNotetakerTabInTheBoardWhileIdleStillEndsTheSession() throws {
        let coordinator = Self.makeCoordinator()
        let webView = BasilBoardWebView()
        webView.meetingSessionCoordinatorProvider = { coordinator }
        webView.startBoardActivityPublisherIfNeeded()
        webView.handleMessage(name: "basilBoardBridge", body: ["type": "activateBoardMeetingsSurface"])

        webView.handleMessage(name: "basilBoardBridge", body: ["type": "deactivateBoardMeetingsSurface"])

        XCTAssertNil(coordinator.viewModel)
        webView.tearDown()
    }

    func testClosingTheBoardWhileOnTheNotetakerTabDoesNotLeaveABusySessionRunning() throws {
        let coordinator = Self.makeCoordinator()
        let webView = BasilBoardWebView()
        webView.meetingSessionCoordinatorProvider = { coordinator }
        webView.startBoardActivityPublisherIfNeeded()
        webView.handleMessage(name: "basilBoardBridge", body: ["type": "activateBoardMeetingsSurface"])
        let model = try XCTUnwrap(coordinator.viewModel)
        model.isPostProcessing = true

        webView.tearDown()

        XCTAssertNil(coordinator.viewModel)
    }
}
