import AppKit
import Foundation

/// Tells the person, in a dialog, that the backend did not start, why, and where the log is.
///
/// Two things can notice the same failure: the launch script exiting with an error, and the splash window seeing the backend's progress report say it failed or stop. They would otherwise show the dialog twice, so a second request within ``repeatSuppressionSeconds`` of the first is ignored, and so is any request made while the dialog is open.
@MainActor
final class BackendStartFailurePresenter {
    static let shared = BackendStartFailurePresenter()
    static let repeatSuppressionSeconds: TimeInterval = 120

    private var isPresenting = false
    private var lastPresentedAt: Date?

    init() {}

    func shouldPresent(now: Date) -> Bool {
        guard !isPresenting else { return false }
        guard let lastPresentedAt else { return true }
        return now.timeIntervalSince(lastPresentedAt) >= Self.repeatSuppressionSeconds
    }

    /// Takes the one allowed presentation, or returns false when another is open or one was shown recently. A caller that got true must call ``finishPresentation()``.
    func claimPresentation(now: Date) -> Bool {
        guard shouldPresent(now: now) else { return false }
        isPresenting = true
        lastPresentedAt = now
        return true
    }

    func finishPresentation() {
        isPresenting = false
    }

    /// The backend log of a full build, which is where the launch script and the backend write what went wrong.
    static func backendLogURL() -> URL? {
        guard let bundleID = Bundle.main.bundleIdentifier,
              let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return support.appendingPathComponent(bundleID, isDirectory: true)
            .appendingPathComponent("logs", isDirectory: true)
            .appendingPathComponent("backend.log")
    }

    func present(reason: String, now: Date = Date()) {
        guard claimPresentation(now: now) else { return }
        defer { finishPresentation() }

        NSLog("❌ BASIL: The backend did not start: %@", reason)
        let logURL = Self.backendLogURL().flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
        let logSentence = logURL.map { "\n\nThe full log is at \($0.path)." } ?? ""
        var buttons = ["Quit Basil", "Dismiss"]
        if logURL != nil { buttons.insert("Show Log", at: 0) }

        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert(
            title: "Basil could not start its background service",
            message: "Basil needs it for transcription, agent tasks, and your saved data, so most of the app will not work until it starts.\n\nWhat went wrong: \(reason).\(logSentence)",
            style: .critical,
            buttons: buttons
        )
        let response = alert.runModal()
        alert.window.orderOut(nil)

        let chosen = response.rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
        guard chosen >= 0, chosen < buttons.count else { return }
        switch buttons[chosen] {
        case "Show Log":
            if let logURL { NSWorkspace.shared.activateFileViewerSelecting([logURL]) }
        case "Quit Basil":
            NSApp.terminate(nil)
        default:
            break
        }
    }
}
