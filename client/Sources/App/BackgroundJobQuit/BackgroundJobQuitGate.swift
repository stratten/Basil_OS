import AppKit
import Foundation

/// Decides, when the person quits Basil, whether background jobs that are still running may stay alive without it. The decision itself is made in a web window and recorded by the backend; this type only decides whether to ask and reports the outcome to the code that is quitting.
@MainActor
final class BackgroundJobQuitGate {
    static let shared = BackgroundJobQuitGate()

    /// True once this launch has been cleared to quit. A canceled prompt leaves it false, so the next quit asks again.
    private(set) var hasResolved = false

    private var host: BackgroundJobQuitWindowHost?
    private var isResolving = false
    private var waiting: [(Bool) -> Void] = []

    private init() {}

    /// True when quitting should first look for running background jobs: the person has not chosen to always stop them, and this launch has not already been cleared to quit.
    var shouldPrompt: Bool {
        !hasResolved && !APIClient.shared.getCachedAgentTaskSettings().stopBackgroundJobsOnQuit
    }

    /// Calls `completion(true)` once quitting may go ahead, and `completion(false)` if the person backed out. The completion is never called before this method returns. A second call while the first is still open joins it.
    func resolve(_ completion: @escaping (Bool) -> Void) {
        guard shouldPrompt else {
            DispatchQueue.main.async { completion(true) }
            return
        }
        waiting.append(completion)
        if let host {
            host.bringToFront()
            return
        }
        guard !isResolving else { return }
        isResolving = true
        Task { @MainActor in
            let count = await Self.runningJobCount()
            guard count > 0 else {
                finish(proceed: true)
                return
            }
            let host = BackgroundJobQuitWindowHost()
            host.onFinished = { [weak self] proceed in
                self?.finish(proceed: proceed)
            }
            self.host = host
            host.show()
        }
    }

    private func finish(proceed: Bool) {
        if proceed {
            hasResolved = true
        }
        host = nil
        isResolving = false
        let callbacks = waiting
        waiting = []
        for callback in callbacks {
            callback(proceed)
        }
    }

    private struct RunningJobsResponse: Decodable {
        let jobs: [RunningJob]
    }

    private struct RunningJob: Decodable {}

    /// How many background jobs are running across every task. Zero when the backend cannot be reached, because a backend that is down has nothing to keep.
    private static func runningJobCount() async -> Int {
        do {
            let data = try await APIClient.shared.get("/api/v1/agent-tasks/background-jobs/running")
            return try JSONDecoder().decode(RunningJobsResponse.self, from: data).jobs.count
        } catch {
            #if DEBUG
            DevLogger.shared.warning("[BackgroundJobQuitGate] Could not read running jobs, quitting without asking: \(error.localizedDescription)", context: "AppDelegate")
            #endif
            return 0
        }
    }
}
