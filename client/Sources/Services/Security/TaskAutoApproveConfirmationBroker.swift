import Foundation

/// Holds the "are you sure?" questions that a task window's auto-approve switch has put to its user, until the window answers each one.
///
/// The question is drawn by the web page, anchored to the switch, instead of by a native alert. Native still owns it: only a question this broker raised can be answered, each is answered once, and any question the window cannot answer is answered "no" so a request never waits forever. A closed window, a reloaded page, and a question left unanswered for ``timeout`` all count as "no".
@MainActor
final class TaskAutoApproveConfirmationBroker {
    /// Shows the question in the window. Called once for each question, with the id of the request that raised it.
    typealias Present = @MainActor (_ requestId: String, _ prompt: ExecutionApprovalRiskPrompt) -> Void

    /// How long a question can go unanswered before it is answered "no".
    nonisolated static let defaultTimeout: TimeInterval = 300

    private var waiting: [String: CheckedContinuation<Bool, Never>] = [:]
    private let present: Present
    private let timeout: TimeInterval

    init(timeout: TimeInterval = TaskAutoApproveConfirmationBroker.defaultTimeout, present: @escaping Present) {
        self.timeout = timeout
        self.present = present
    }

    /// Whether any question is waiting for an answer.
    var hasWaitingQuestion: Bool {
        !waiting.isEmpty
    }

    /// Puts the question to the window and returns what the user answered. A second question for a request that is still waiting answers the first "no".
    func confirm(requestId: String, prompt: ExecutionApprovalRiskPrompt) async -> Bool {
        await withCheckedContinuation { continuation in
            if let earlier = waiting.updateValue(continuation, forKey: requestId) {
                earlier.resume(returning: false)
            }
            present(requestId, prompt)
            let timeoutNanoseconds = UInt64(max(0, timeout) * 1_000_000_000)
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: timeoutNanoseconds)
                self?.resolve(requestId: requestId, allow: false)
            }
        }
    }

    /// Records the user's answer. Returns false, and changes nothing, for a request with no waiting question, such as one already answered or one this broker never raised.
    @discardableResult
    func resolve(requestId: String, allow: Bool) -> Bool {
        guard let continuation = waiting.removeValue(forKey: requestId) else { return false }
        continuation.resume(returning: allow)
        return true
    }

    /// Answers every waiting question "no", for a window that is closing or whose page was reloaded and so lost them.
    func denyAll() {
        let all = waiting
        waiting.removeAll()
        for continuation in all.values {
            continuation.resume(returning: false)
        }
    }
}
