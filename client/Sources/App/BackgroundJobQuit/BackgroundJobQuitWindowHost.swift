import AppKit
import Foundation
@preconcurrency import WebKit

/// The window that asks which running background jobs to keep when Basil quits. The page (`quit-jobs.html` in the agent task web assets) fetches the jobs, follows them live, and saves the decision itself; this host loads it, hands it the backend port, the address of the event socket and the theme, and turns its three messages into one result for `BackgroundJobQuitGate`: proceed with the quit, or back out. Closing the window with its close control, Escape, or Command-W backs out.
///
/// It is a custom-chrome window like Basil's other web windows: a borderless, transparent window whose page draws the frame, border, and header, with a native drag strip laid over the header. It sits in the alert tier so a task window can never cover it while Basil waits for the answer.
@MainActor
final class BackgroundJobQuitWindowHost: NSObject, WKScriptMessageHandler, WKNavigationDelegate, NSWindowDelegate, AppearanceRefreshable {
    var onFinished: ((Bool) -> Void)?

    private let webView: FirstClickWebView
    /// The window, kept after it closes so a test can read how it was built.
    private(set) var window: NSWindow?
    private var keyboardShortcuts: WindowKeyboardShortcuts?
    private var hasReceivedReady = false
    private var hasFinished = false
    private let maxInitAttempts = 40

    private static let windowSize = NSSize(width: 580, height: 520)
    private static let minimumWindowSize = NSSize(width: 460, height: 380)
    private static let headerHeight: CGFloat = 44
    /// The page's close control ends this far from the window's left edge: the frame inset, the header's 16 point padding, the 20 point control, and a few points of slack. A mouse-down to its right drags the window.
    private static let closeControlWidth: CGFloat = 44

    override init() {
        let configuration = BasilWebViewConfigurationFactory.makeConfiguration()
        let webView = FirstClickWebView(frame: .zero, configuration: configuration)
        self.webView = webView
        super.init()
        configuration.userContentController.add(self, name: "agentTaskBridge")
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
    }

    func show() {
        // Live appearance edits (colors, finish, font, text size) reach this window through the coordinator.
        AppearanceRefreshCoordinator.shared.register(self)
        let window = CustomBorderlessWindow(
            contentRect: NSRect(x: 0, y: 0, width: Self.windowSize.width, height: Self.windowSize.height),
            styleMask: [.borderless, .resizable],
            backing: .buffered,
            defer: false
        )
        window.configureFloatingWidget(title: "Quit Basil", releasedWhenClosed: false, tier: .alert)
        window.contentMinSize = Self.minimumWindowSize
        window.contentView = webView
        WebKitWindowChromeAppearance.apply(to: window)
        window.delegate = self
        window.center()
        keyboardShortcuts = WindowKeyboardShortcuts(window: window)
        self.window = window
        installDragArea()
        loadContent()
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    /// A transparent strip over the header, so the window can be moved by it. The page's close control stays clickable.
    private func installDragArea() {
        let dragView = WindowDragAreaView(
            leadingInteractiveWidth: Self.closeControlWidth,
            trailingInteractiveWidth: 0,
            enablesDoubleClickFill: false
        )
        dragView.translatesAutoresizingMaskIntoConstraints = false
        webView.addSubview(dragView)
        NSLayoutConstraint.activate([
            dragView.topAnchor.constraint(equalTo: webView.topAnchor),
            dragView.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
            dragView.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
            dragView.heightAnchor.constraint(equalToConstant: WebKitWindowChromeAppearance.frameInset + Self.headerHeight),
        ])
    }

    func bringToFront() {
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    func refreshAppearance() {
        guard hasReceivedReady else { return }
        webView.callBasilFunction(
            "window.basilQuitJobs.onThemeChanged",
            args: [AestheticWebPayload.themePayload(), AestheticWebPayload.fontPayload()],
            logTag: "BackgroundJobQuitWindow",
            logContext: "AppDelegate"
        )
    }

    private func loadContent() {
        guard let resourceURL = Bundle.main.resourceURL else {
            #if DEBUG
            DevLogger.shared.error("[BackgroundJobQuitWindow] Could not get bundle resource URL", context: "AppDelegate")
            #endif
            return
        }
        let webAssetsFolder = resourceURL.appendingPathComponent("AgentTaskWebAssets")
        let htmlURL = webAssetsFolder.appendingPathComponent("src/entries/quit-jobs.html")
        if FileManager.default.fileExists(atPath: htmlURL.path) {
            webView.loadFileURL(htmlURL, allowingReadAccessTo: webAssetsFolder)
        } else {
            #if DEBUG
            DevLogger.shared.error("[BackgroundJobQuitWindow] HTML file NOT found at: \(htmlURL.path)", context: "AppDelegate")
            #endif
            // Without the page the person cannot choose, so quitting must not be held hostage: back out and let them try again after a rebuild.
            complete(proceed: false)
        }
    }

    private func sendInitWithRetry(attempt: Int) {
        guard !hasReceivedReady, !hasFinished else { return }
        guard attempt < maxInitAttempts else {
            #if DEBUG
            DevLogger.shared.error("[BackgroundJobQuitWindow] init never acknowledged after \(attempt) attempts", context: "AppDelegate")
            #endif
            return
        }
        let port = APIClient.shared.currentPort
        let config: [String: Any] = [
            "port": port,
            "wsUrl": "ws://localhost:\(port)/ws",
            "theme": AestheticWebPayload.themePayload(),
            "fonts": AestheticWebPayload.fontPayload(),
        ]
        webView.callBasilFunction(
            "window.basilQuitJobs.init",
            args: [config],
            logTag: "BackgroundJobQuitWindow",
            logContext: "AppDelegate"
        )
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.sendInitWithRetry(attempt: attempt + 1)
        }
    }

    private func complete(proceed: Bool) {
        guard !hasFinished else { return }
        hasFinished = true
        window?.close()
        onFinished?(proceed)
    }

    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        Task { @MainActor in
            guard message.frameInfo.isMainFrame else { return }
            handleMessage(body: message.body)
        }
    }

    private func handleMessage(body: Any) {
        guard let dict = body as? [String: Any], let type = dict["type"] as? String else { return }
        switch type {
        case "quitJobsReady":
            hasReceivedReady = true
        case "quitJobsResolved":
            complete(proceed: true)
        case "quitJobsCanceled":
            complete(proceed: false)
        default:
            break
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        sendInitWithRetry(attempt: 0)
    }

    func windowWillClose(_ notification: Notification) {
        AppearanceRefreshCoordinator.shared.unregister(self)
        keyboardShortcuts?.cleanup()
        keyboardShortcuts = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "agentTaskBridge")
        // The close button is the person backing out. `complete` has already set `hasFinished` when the page or a missing page closed the window.
        if !hasFinished {
            hasFinished = true
            onFinished?(false)
        }
    }
}
