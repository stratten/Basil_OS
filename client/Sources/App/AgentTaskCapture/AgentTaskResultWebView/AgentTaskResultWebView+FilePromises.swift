import AppKit

/// Files collected from the callbacks of one drop's file promises. The callbacks arrive on the queue the drop passes in, so the list is guarded by a lock.
private final class PromisedFileResults: @unchecked Sendable {
    private let lock = NSLock()
    private var paths: [String] = []
    private var failures = 0

    func add(path: String) {
        lock.lock()
        defer { lock.unlock() }
        paths.append(path)
    }

    func addFailure() {
        lock.lock()
        defer { lock.unlock() }
        failures += 1
    }

    func snapshot() -> (paths: [String], failures: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (paths, failures)
    }
}

extension AgentTaskResultWebView {
    /// Hands files the person dropped to the page the same way a file picked from the Attach button is handed over, including giving a follow-up recording first refusal.
    func deliverDroppedFiles(_ paths: [String]) {
        if followUpCaptureDropSink?(paths) == true { return }
        callJS("window.basilAgentTask.onFilesPicked", args: paths)
    }

    /// Saves files a drag source only promised (Mail attachments, Photos, a browser download in progress) into the focused task's workspace folder, then attaches them. They are kept, not staged in a temporary folder: the agent works from that folder, and the files stay with the task after the window closes.
    ///
    /// If another task is focused by the time the files arrive, they stay saved in the first task's folder and are not attached to the other task's note box.
    func receivePromisedFiles(_ receivers: [NSFilePromiseReceiver]) {
        guard let chainKey = lastReportedFocusedAgentStatus?.agentTaskId, !chainKey.isEmpty else {
            DevLogger.shared.info("File drop: \(receivers.count) promised file source(s) not saved, no task is focused in this window", context: "FileDrop")
            return
        }
        let directory: URL
        do {
            directory = try AgentTaskWorkspaceDirectory.ensureExists(forChain: chainKey)
        } catch {
            DevLogger.shared.error("File drop: could not make the task workspace folder: \(error.localizedDescription)", context: "FileDrop")
            return
        }

        let results = PromisedFileResults()
        let group = DispatchGroup()
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        for receiver in receivers {
            // The reader is called once for each file a promise holds, so the group waits for that many calls.
            let promisedCount = max(receiver.fileNames.count, 1)
            for _ in 0..<promisedCount { group.enter() }
            receiver.receivePromisedFiles(atDestination: directory, options: [:], operationQueue: queue) { url, error in
                if let error {
                    DevLogger.shared.error("File drop: a promised file could not be saved: \(error.localizedDescription)", context: "FileDrop")
                    results.addFailure()
                } else {
                    results.add(path: url.path)
                }
                group.leave()
            }
        }
        // A promise that fails may call its reader fewer times than it has files, so the wait is bounded. Whatever was saved by then is attached; a file that arrives later is still in the folder.
        // Read on the main actor here, because the background closure below cannot touch main-actor state.
        let waitSeconds = Self.promisedFilesWaitSeconds
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            if group.wait(timeout: .now() + waitSeconds) == .timedOut {
                DevLogger.shared.info("File drop: gave up waiting for promised files after \(Int(waitSeconds)) seconds", context: "FileDrop")
            }
            DispatchQueue.main.async { self?.finishPromisedFiles(results, chainKey: chainKey) }
        }
    }

    private static let promisedFilesWaitSeconds: TimeInterval = 300

    private func finishPromisedFiles(_ results: PromisedFileResults, chainKey: String) {
        let outcome = results.snapshot()
        DevLogger.shared.info("File drop: saved \(outcome.paths.count) promised file(s) to the task workspace, \(outcome.failures) failed", context: "FileDrop")
        guard !outcome.paths.isEmpty else { return }
        guard lastReportedFocusedAgentStatus?.agentTaskId == chainKey else {
            DevLogger.shared.info("File drop: another task is focused now, the saved files were not attached", context: "FileDrop")
            return
        }
        deliverDroppedFiles(outcome.paths)
    }
}
