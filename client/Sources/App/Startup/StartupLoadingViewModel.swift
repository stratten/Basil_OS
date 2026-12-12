import Foundation

@MainActor
final class StartupLoadingViewModel {
    private(set) var currentMessage = "Starting Basil..."

    private let minimumVisibleDuration: TimeInterval
    private var monitoringTimer: Timer?
    private var onCompletionCallback: (() -> Void)?
    private var onMessageChanged: ((String) -> Void)?
    private var didComplete = false
    private var hideWhenReady = false
    private var drawnInAt: Date?

    /// How long to wait before the failsafe looks at whether the backend has answered.
    private let failsafeSeconds: TimeInterval
    /// The longest the window stays up for a backend that has still not answered. After this it hides anyway, so a backend that failed to start cannot hold the window forever.
    private let slowStartLimitSeconds: TimeInterval
    private let slowStartRecheckSeconds: TimeInterval
    private var startedAt: Date?
    private(set) var backendReached = false

    /// Where the backend's own report of what it is doing comes from. The window uses it before the backend can answer a request, and the default reports nothing.
    private let progressProvider: () -> BackendStartupProgress?
    /// Set once the backend has reported a failure or stopped reporting. The window then stays up with the reason until the person closes it.
    private(set) var failureReason: String?
    /// True while the backend is starting and its heartbeat is fresh, which means a long wait is the backend working and not hung.
    private(set) var backendIsReportingProgress = false
    private var onFailureCallback: ((String) -> Void)?

    static let slowStartMessage = "Still starting. This can take a minute on a slower Mac."

    init(
        minimumVisibleDuration: TimeInterval = 2,
        failsafeSeconds: TimeInterval = 15,
        slowStartLimitSeconds: TimeInterval = 120,
        slowStartRecheckSeconds: TimeInterval = 5,
        progressProvider: @escaping () -> BackendStartupProgress? = { nil }
    ) {
        self.minimumVisibleDuration = minimumVisibleDuration
        self.failsafeSeconds = failsafeSeconds
        self.slowStartLimitSeconds = slowStartLimitSeconds
        self.slowStartRecheckSeconds = slowStartRecheckSeconds
        self.progressProvider = progressProvider
    }

    func startMonitoring() {
        #if DEBUG
        DevLogger.shared.info("StartupLoadingViewModel: StartMonitoring called (API polling)", context: "StartupLoadingWindow")
        #endif

        monitoringTimer?.invalidate()

        monitoringTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.evaluateStartupProgress()
                self?.fetchAndUpdateStatus()
            }
        }

        markStarted()
        DispatchQueue.main.asyncAfter(deadline: .now() + failsafeSeconds) { [weak self] in
            Task { @MainActor in
                self?.evaluateFailsafe()
            }
        }
    }

    func markStarted(at date: Date = Date()) {
        startedAt = date
    }

    /// Records that the backend answered a status request, which means the splash is waiting on startup steps and not on a backend that has not come up.
    func noteBackendReached() {
        backendReached = true
    }

    /// Reads the backend's own startup report and shows the step it is in. Before the backend can answer a request this is the only way to know what it is doing. A report with a fresh heartbeat means the wait is the backend working, so the failsafe lets the window stay up however long it takes. A reported failure, or a heartbeat that stopped, is a failure the person is told about.
    func evaluateStartupProgress(now: Date = Date()) {
        guard !didComplete, failureReason == nil, let startedAt else { return }
        guard let progress = progressProvider(), progress.belongsToLaunch(startedAfter: startedAt) else {
            backendIsReportingProgress = false
            return
        }
        switch progress.state {
        case .ready:
            backendIsReportingProgress = false
        case .failed:
            fail(reason: progress.failureReason)
        case .starting:
            if progress.heartbeatAge(now: now) >= BackendStartupProgress.stallSeconds {
                fail(reason: progress.stalledReason)
            } else {
                backendIsReportingProgress = true
                publish(progress.startingMessage)
            }
        }
    }

    func onFailure(_ callback: @escaping (String) -> Void) {
        onFailureCallback = callback
    }

    private func fail(reason: String) {
        failureReason = reason
        backendIsReportingProgress = false
        publish(BackendStartupProgress.failureMessage(reason: reason))
        onFailureCallback?(reason)
    }

    private func publish(_ message: String) {
        guard message != currentMessage else { return }
        currentMessage = message
        onMessageChanged?(message)
    }

    /// The failsafe that keeps the splash from outliving a startup that never finishes. A backend that has answered but never reports "Launching interface" is hidden at once, as before. A backend that has not answered at all is most likely just slow, on a Mac with less memory for instance, so the window stays up and is rechecked, until the limit, unless the backend is reporting live progress, in which case there is no limit. A backend that failed leaves the window up with the reason.
    func evaluateFailsafe(now: Date = Date()) {
        guard !didComplete, failureReason == nil, let startedAt else { return }
        evaluateStartupProgress(now: now)
        guard failureReason == nil else { return }
        let elapsed = now.timeIntervalSince(startedAt)
        if backendReached || (elapsed >= slowStartLimitSeconds && !backendIsReportingProgress) {
            #if DEBUG
            DevLogger.shared.warning("Failsafe: Hiding startup window after \(Int(elapsed)) seconds (backend reached: \(backendReached))", context: "StartupLoadingWindow")
            #endif
            complete(immediately: true)
            return
        }
        if !backendIsReportingProgress {
            publish(Self.slowStartMessage)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + slowStartRecheckSeconds) { [weak self] in
            Task { @MainActor in
                self?.evaluateFailsafe()
            }
        }
    }

    func stopMonitoring() {
        monitoringTimer?.invalidate()
        monitoringTimer = nil
        startedAt = nil
    }

    func onCompletion(_ callback: @escaping () -> Void) {
        onCompletionCallback = callback
    }

    func onStatusChange(_ callback: @escaping (String) -> Void) {
        onMessageChanged = callback
    }

    func markDrawnIn() {
        guard drawnInAt == nil else { return }
        drawnInAt = Date()
        finishIfReady()
    }

    func complete(immediately: Bool = false) {
        if immediately {
            finishNow()
            return
        }
        hideWhenReady = true
        finishIfReady()
    }

    private func finishIfReady() {
        guard hideWhenReady, !didComplete else { return }
        guard let drawnInAt else { return }
        let remaining = minimumVisibleDuration - Date().timeIntervalSince(drawnInAt)
        if remaining <= 0 {
            finishNow()
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + remaining) { [weak self] in
            self?.finishIfReady()
        }
    }

    private func finishNow() {
        guard !didComplete else { return }
        didComplete = true
        stopMonitoring()
        onCompletionCallback?()
    }

    private func fetchAndUpdateStatus() {
        Task {
            do {
                let statusResponse = try await APIClient.shared.fetchStartupStatus()
                noteBackendReached()
                let newMessage = statusResponse.message

                if newMessage != currentMessage {
                    currentMessage = newMessage
                    onMessageChanged?(newMessage)
                    #if DEBUG
                    DevLogger.shared.info("Status updated via API: \(newMessage)", context: "StartupLoadingWindow")
                    #endif
                }

                if newMessage.contains("Launching interface") {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                        Task { @MainActor in
                            self.complete()
                        }
                    }
                }
            } catch APIError.backendNotAvailable {
                #if DEBUG
                if Int.random(in: 0..<10) == 0 {
                    DevLogger.shared.warning("Backend not available yet while fetching startup status.", context: "StartupLoadingWindow")
                }
                #endif
            } catch {
                #if DEBUG
                DevLogger.shared.warning("Error fetching startup status: \(error.localizedDescription)", context: "StartupLoadingWindow")
                #endif
            }
        }
    }
}
