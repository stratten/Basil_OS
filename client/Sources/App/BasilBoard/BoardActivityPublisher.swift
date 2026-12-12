import Combine
import Foundation

/// What the live meeting is doing, in the terms the Home board's bubble and rail use.
enum BoardMeetingActivity: String, Equatable {
    case idle
    case recording
    case paused
    case processing

    /// A paused recording is still a recording: it holds the session open, so it counts as recording for retention.
    @MainActor
    static func current(of viewModel: LiveTranscriptionViewModel?) -> BoardMeetingActivity {
        guard let viewModel else { return .idle }
        if viewModel.isRecording { return viewModel.isCapturePaused ? .paused : .recording }
        if viewModel.connectionState == .connecting
            || viewModel.transcriptionState == .loadingModels
            || viewModel.isPostProcessing
            || viewModel.isAnalyzing {
            return .processing
        }
        return .idle
    }

    /// True while there is work a tab switch must not cancel: a recording (live or paused), post-processing, or analysis. Loading models alone is not worth keeping a hidden session open for.
    @MainActor
    static func hasWorkWorthKeeping(_ viewModel: LiveTranscriptionViewModel?) -> Bool {
        guard let viewModel else { return false }
        return viewModel.isRecording || viewModel.isPostProcessing || viewModel.isAnalyzing
    }
}

/// One coalesced description of everything the Home board needs from native to color its bubble and rail: which capabilities are open in their own window, which agent task threads are open in their own window, and what the meeting is doing. The page adds what it can see itself (agent tasks and chat streaming over the backend, Home voice capture).
struct BoardActivitySnapshot: Equatable {
    var agentTasksStandaloneVisible: Bool
    var meetingsStandaloneVisible: Bool
    var chatsStandaloneVisible: Bool
    var detachedAgentRootIds: [String]
    var meeting: BoardMeetingActivity

    var payload: [String: Any] {
        [
            "standaloneVisible": [
                "agentTasks": agentTasksStandaloneVisible,
                "meetings": meetingsStandaloneVisible,
                "chats": chatsStandaloneVisible,
            ],
            "detachedAgentRootIds": detachedAgentRootIds,
            "meeting": meeting.rawValue,
        ]
    }
}

/// Pushes `onBoardActivityChanged` to the main Home board page for as long as that Board window exists, whether or not any tab is mounted. The per-tab availability callbacks only fire while their tab is mounted; this is the always-on view the rail's detach buttons and the header bubble need.
///
/// It also keeps a recording alive across a tab switch. The embedded Notetaker host detaches its presentation when its tab unmounts, and the shared session stops itself when the last presentation detaches. While there is work worth keeping (see `BoardMeetingActivity.hasWorkWorthKeeping`), `retainMeetingSessionIfBusy()` holds one headless presentation of its own. It lets go when the work ends, when the standalone Notetaker window takes over (it holds its own presentation), and when the Board window goes away, so a recording is never left running with no window and no Board to stop it from.
@MainActor
final class BoardActivityPublisher: AgentTaskResultDetachedRootsObserver {
    private let emit: (String, [String: Any]) -> Void
    private let meetingSessionCoordinatorProvider: () -> MeetingSessionCoordinator?
    private let observerId = UUID()
    private var detachedAgentRootIds: [String]
    private var lastPublished: BoardActivitySnapshot?
    private var publishScheduled = false
    private var started = false
    private var meetingSessionCoordinator: MeetingSessionCoordinator?
    private var viewModelCancellables = Set<AnyCancellable>()
    private var retainedPresentation: MeetingPresentationToken?

    /// The presentation this publisher holds open while the Notetaker tab is not mounted. `nil` when it holds none.
    var isRetainingMeetingSession: Bool { retainedPresentation != nil }

    init(
        emit: @escaping (String, [String: Any]) -> Void,
        meetingSessionCoordinatorProvider: @escaping () -> MeetingSessionCoordinator?
    ) {
        self.emit = emit
        self.meetingSessionCoordinatorProvider = meetingSessionCoordinatorProvider
        self.detachedAgentRootIds = DetachedAgentTaskWindowManager.shared.detachedRootTaskIds.sorted()
    }

    func start() {
        guard !started else { return }
        started = true
        AgentTaskResultPresentationCoordinator.shared.addObserver(id: observerId) { [weak self] in self?.schedulePublish() }
        MeetingPresentationCoordinator.shared.addObserver(id: observerId) { [weak self] in
            self?.releaseMeetingSessionIfStandaloneTookOver()
            self?.schedulePublish()
        }
        ConversationPresentationCoordinator.shared.addObserver(id: observerId) { [weak self] in self?.schedulePublish() }
        DetachedAgentTaskWindowManager.shared.addObserver(self)
        detachedAgentRootIds = DetachedAgentTaskWindowManager.shared.detachedRootTaskIds.sorted()
        observeMeetingSession()
        publishNow()
    }

    /// Lets go of everything: the coordinator observers, the view model subscriptions, and any retained presentation. Safe to call twice.
    func stop() {
        guard started else { return }
        started = false
        AgentTaskResultPresentationCoordinator.shared.removeObserver(id: observerId)
        MeetingPresentationCoordinator.shared.removeObserver(id: observerId)
        ConversationPresentationCoordinator.shared.removeObserver(id: observerId)
        DetachedAgentTaskWindowManager.shared.removeObserver(self)
        meetingSessionCoordinator?.removeSessionObserver(id: observerId)
        viewModelCancellables.removeAll()
        releaseMeetingSession()
        meetingSessionCoordinator = nil
    }

    // MARK: - Detached agent task windows

    func updateDetachedRoots(_ ids: [String]) {
        let sorted = ids.sorted()
        guard sorted != detachedAgentRootIds else { return }
        detachedAgentRootIds = sorted
        schedulePublish()
    }

    // MARK: - Publishing

    var currentSnapshot: BoardActivitySnapshot {
        BoardActivitySnapshot(
            agentTasksStandaloneVisible: AgentTaskResultPresentationCoordinator.shared.isStandaloneVisible,
            meetingsStandaloneVisible: MeetingPresentationCoordinator.shared.isStandaloneVisible,
            chatsStandaloneVisible: ConversationPresentationCoordinator.shared.isStandaloneVisible,
            detachedAgentRootIds: detachedAgentRootIds,
            meeting: BoardMeetingActivity.current(of: resolvedMeetingSessionCoordinator()?.viewModel)
        )
    }

    /// Publishes after the current change finishes. A `@Published` property announces before it holds its new value, so reading it inside the announcement would report the old one.
    private func schedulePublish() {
        guard started, !publishScheduled else { return }
        publishScheduled = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.publishScheduled = false
            self.publishNow()
        }
    }

    /// Emits the snapshot unless it is the one the page already has.
    func publishNow() {
        guard started else { return }
        let snapshot = currentSnapshot
        guard snapshot != lastPublished else { return }
        lastPublished = snapshot
        emit("onBoardActivityChanged", snapshot.payload)
    }

    /// Emits the snapshot even if it has not changed, for a page that has just reloaded and has lost it.
    func republish() {
        lastPublished = nil
        publishNow()
    }

    // MARK: - Meeting session

    private func resolvedMeetingSessionCoordinator() -> MeetingSessionCoordinator? {
        if let meetingSessionCoordinator { return meetingSessionCoordinator }
        guard let coordinator = meetingSessionCoordinatorProvider() else { return nil }
        meetingSessionCoordinator = coordinator
        return coordinator
    }

    private func observeMeetingSession() {
        guard let coordinator = resolvedMeetingSessionCoordinator() else { return }
        coordinator.addSessionObserver(id: observerId) { [weak self] in
            self?.subscribeToCurrentViewModel()
            self?.schedulePublish()
        }
        subscribeToCurrentViewModel()
    }

    /// Subscribes to the fields that decide the meeting's state. The view model is created and destroyed with the session, so this runs again every time the session changes.
    private func subscribeToCurrentViewModel() {
        viewModelCancellables.removeAll()
        guard let viewModel = meetingSessionCoordinator?.viewModel else {
            retainedPresentation = nil
            return
        }
        let changes: [AnyPublisher<Void, Never>] = [
            viewModel.$isRecording.dropFirst().map { _ in }.eraseToAnyPublisher(),
            viewModel.$isCapturePaused.dropFirst().map { _ in }.eraseToAnyPublisher(),
            viewModel.$isPostProcessing.dropFirst().map { _ in }.eraseToAnyPublisher(),
            viewModel.$isAnalyzing.dropFirst().map { _ in }.eraseToAnyPublisher(),
            viewModel.$connectionState.dropFirst().map { _ in }.eraseToAnyPublisher(),
            viewModel.$transcriptionState.dropFirst().map { _ in }.eraseToAnyPublisher(),
        ]
        Publishers.MergeMany(changes)
            .sink { [weak self] in
                self?.schedulePublish()
                self?.releaseMeetingSessionWhenWorkEnds()
            }
            .store(in: &viewModelCancellables)
    }

    /// Called by the Board just before it tears down the embedded Notetaker host because its tab was left. Holds the session open if there is work in it, so the recording carries on while another tab is showing.
    func retainMeetingSessionIfBusy() {
        guard started,
              retainedPresentation == nil,
              !MeetingPresentationCoordinator.shared.isStandaloneVisible,
              let coordinator = resolvedMeetingSessionCoordinator(),
              BoardMeetingActivity.hasWorkWorthKeeping(coordinator.viewModel) else { return }
        retainedPresentation = coordinator.attachWebPresentation(sink: { _ in }, meterSink: { _ in })
    }

    private func releaseMeetingSessionWhenWorkEnds() {
        guard retainedPresentation != nil else { return }
        // Wait out the announcement so the check reads the new values.
        Task { @MainActor [weak self] in
            guard let self, self.retainedPresentation != nil else { return }
            if !BoardMeetingActivity.hasWorkWorthKeeping(self.meetingSessionCoordinator?.viewModel) {
                self.releaseMeetingSession()
            }
        }
    }

    private func releaseMeetingSessionIfStandaloneTookOver() {
        if MeetingPresentationCoordinator.shared.isStandaloneVisible {
            releaseMeetingSession()
        }
    }

    private func releaseMeetingSession() {
        guard let token = retainedPresentation else { return }
        retainedPresentation = nil
        meetingSessionCoordinator?.detachPresentation(token)
    }
}
