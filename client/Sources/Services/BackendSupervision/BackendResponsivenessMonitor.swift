import AppKit
import Foundation

/// Watches the backend the client launched. When it stops answering it offers a restart after 15 seconds, and if it is still not answering after a minute it restarts it without asking.
///
/// The backend heartbeat banner in the web views says the service is not responding, but a backend that is frozen for good never recovers, and until now the only way out was quitting Basil or restarting the backend by hand. Nothing legitimate keeps the backend from answering a health check for a minute, so a minute of silence means something has gone wrong, and waiting longer only loses work. This monitor probes `/health` every few seconds from the native side, which is independent of the web views and of the backend's own watchdog. The restart reuses ``AppDelegate/startBackendProcess()``, whose launch script already terminates the old process by pid file and by port before starting a new one. Live recordings reconnect on their own afterward and replay the audio the new process has not recorded yet.
///
/// Automatic restarts are rationed by ``BackendResponsivenessTracker``, so a backend that crashes as soon as it starts is not restarted forever; after the allowance is used up the monitor only offers.
///
/// It runs when the client owns the backend, and in the development build that `./dev.sh` starts, where the restart runs `scripts/dev-backend.sh` instead (see ``DevelopmentBackendRestart``). Any other client started with `--no-backend-startup`, and every validation launch, never starts it.
@MainActor
final class BackendResponsivenessMonitor {
    static let shared = BackendResponsivenessMonitor()

    static let probeIntervalSeconds = 5.0
    static let probeTimeoutSeconds = 4.0
    static let offerAfterSeconds = 15.0
    static let restartAfterSeconds = 60.0
    static let reofferAfterSeconds = 300.0

    /// Ends the restart offer because the streak reached the automatic-restart threshold while the alert was open.
    private static let automaticRestartResponse = NSApplication.ModalResponse(rawValue: 2000)
    /// Ends the restart offer because the backend answered again while the alert was open.
    private static let recoveredResponse = NSApplication.ModalResponse(rawValue: 2001)

    private var tracker = BackendResponsivenessTracker(
        offerAfterSeconds: BackendResponsivenessMonitor.offerAfterSeconds,
        restartAfterSeconds: BackendResponsivenessMonitor.restartAfterSeconds,
        reofferAfterSeconds: BackendResponsivenessMonitor.reofferAfterSeconds
    )
    private var monitorTask: Task<Void, Never>?
    private var isHandlingOffer = false
    private var isProbingDuringOffer = false
    private var restartBackend: (@MainActor () async -> Void)?
    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = BackendResponsivenessMonitor.probeTimeoutSeconds
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration)
    }()

    private init() {}

    /// Starts probing; calling it again is harmless. `restartBackend` must stop the stuck backend and start a fresh one, returning once the new one is ready or has failed to start.
    func start(restartBackend: @escaping @MainActor () async -> Void) {
        guard monitorTask == nil else { return }
        self.restartBackend = restartBackend
        monitorTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(BackendResponsivenessMonitor.probeIntervalSeconds * 1_000_000_000))
                await self?.probeOnce()
            }
        }
    }

    /// Uptime that does not advance while the Mac sleeps, so waking from sleep is not counted as time the backend was unresponsive.
    private static func monotonicSeconds() -> Double {
        Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
    }

    private func healthRequest() -> URLRequest? {
        guard let url = URL(string: APIClient.shared.baseURL + "/health") else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = Self.probeTimeoutSeconds
        return request
    }

    private func isBackendResponding() async -> Bool {
        guard let request = healthRequest() else { return false }
        do {
            let (_, response) = try await session.data(for: request)
            return (response as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    private func probeOnce() async {
        guard !APIClient.isBackendShuttingDown, !isHandlingOffer else { return }
        let isHealthy = await isBackendResponding()
        guard !APIClient.isBackendShuttingDown, !isHandlingOffer else { return }
        switch tracker.record(isHealthy: isHealthy, now: Self.monotonicSeconds()) {
        case .offerRestart(let unresponsiveSeconds):
            await offerRestart(unresponsiveSeconds: unresponsiveSeconds)
        case .restartAutomatically(let unresponsiveSeconds):
            await restartAutomatically(unresponsiveSeconds: unresponsiveSeconds)
        case .recoveredAfterOffer:
            NSLog("✅ BASIL: Backend answered again after a restart offer was shown")
        case nil:
            break
        }
    }

    private func offerRestart(unresponsiveSeconds: Double) async {
        isHandlingOffer = true
        defer { isHandlingOffer = false }
        NSLog("⚠️ BASIL: Backend has not answered /health for %.0f seconds; offering a restart", unresponsiveSeconds)

        let automaticSentence = tracker.automaticRestartIsAllowed(at: Self.monotonicSeconds())
            ? " If it is still not answering after a minute, Basil restarts it automatically."
            : ""
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert(
            title: "Basil's background service isn't responding",
            message: "It has not answered for about \(Int(unresponsiveSeconds.rounded())) seconds.\(automaticSentence) Restarting ends whatever it is doing right now, such as a transcription or an agent task, and starts it again.",
            buttons: ["Restart Now", "Wait"]
        )
        let response = runOffer(alert)
        // Closing the alert programmatically leaves its window on screen.
        alert.window.orderOut(nil)

        switch response {
        case Self.recoveredResponse:
            NSLog("✅ BASIL: Backend recovered while the restart offer was open")
            tracker.clearStreak()
            return
        case Self.automaticRestartResponse:
            await restartAfterRecheck(reason: "automatically, after the restart offer went unanswered for a minute of silence")
        case .alertFirstButtonReturn:
            await restartAfterRecheck(reason: "at the user's request")
        default:
            NSLog("ℹ️ BASIL: User chose to keep waiting for the backend")
        }
    }

    /// Shows `alert` modally while still probing the backend, so the offer closes by itself when the backend recovers or when the streak reaches the automatic-restart threshold. Timers and main-queue blocks keep running inside a modal session when they are scheduled in the common run loop modes.
    private func runOffer(_ alert: NSAlert) -> NSApplication.ModalResponse {
        let timer = Timer(timeInterval: Self.probeIntervalSeconds, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.probeWhileOfferIsOpen() }
        }
        RunLoop.main.add(timer, forMode: .common)
        defer { timer.invalidate() }
        return alert.runModal()
    }

    private func probeWhileOfferIsOpen() {
        guard !isProbingDuringOffer, let request = healthRequest() else { return }
        isProbingDuringOffer = true
        session.dataTask(with: request) { [weak self] _, response, _ in
            let isHealthy = (response as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.isProbingDuringOffer = false
                    switch self.tracker.record(isHealthy: isHealthy, now: Self.monotonicSeconds()) {
                    case .restartAutomatically:
                        NSApp.stopModal(withCode: Self.automaticRestartResponse)
                    case .recoveredAfterOffer:
                        NSApp.stopModal(withCode: Self.recoveredResponse)
                    case .offerRestart, nil:
                        break
                    }
                }
            }
        }.resume()
    }

    private func restartAutomatically(unresponsiveSeconds: Double) async {
        isHandlingOffer = true
        defer { isHandlingOffer = false }
        NSLog("⚠️ BASIL: Backend has not answered /health for %.0f seconds", unresponsiveSeconds)
        await restartAfterRecheck(reason: "automatically after \(Int(unresponsiveSeconds.rounded())) seconds without an answer")
    }

    /// The backend may have recovered while the decision was being made, and a needless restart would end real work.
    private func restartAfterRecheck(reason: String) async {
        if await isBackendResponding() {
            NSLog("✅ BASIL: Backend recovered before it could be restarted; not restarting it")
            tracker.clearStreak()
            return
        }
        NSLog("🔄 BASIL: Restarting the unresponsive backend \(reason)")
        await restartBackend?()
        await APIClient.shared.updatePortAndCheckStatus()
        tracker.clearStreak()
    }
}
