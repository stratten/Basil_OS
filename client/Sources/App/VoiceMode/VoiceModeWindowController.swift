import AppKit
import Combine
@preconcurrency import WebKit

/// Hosts the React Voice Mode window (`web-components/VoiceModePanel`). Swift keeps only what the Mac requires here: the window, the microphone and speaker state that lives in `VoiceModeCoordinator`, and a bridge that mirrors that state into the page and relays its few commands. Everything on screen, and every call to the backend's `/voice-mode/` routes, is in the web bundle.
@MainActor
final class VoiceModeWindowController: NSObject, NSWindowDelegate, AppearanceRefreshable, WKScriptMessageHandler, WKNavigationDelegate {
    static let shared = VoiceModeWindowController()
    static let bridgeName = "voiceModePanelBridge"
    static let protocolVersion = 1
    /// The drag strip passes clicks through for this many points from the left edge. The close, minimize and collapse controls end 88 points from the left (4 frame inset, 16 header padding, three 20 point buttons, 4 point gaps), so a smaller value lets the strip swallow clicks meant for them and turn each into a window drag.
    static let dragStripLeadingPassThrough: CGFloat = 92
    static let dragStripTrailingPassThrough: CGFloat = 40

    private var window: NSWindow?
    private var webView: WKWebView?
    private var keyboardShortcuts: WindowKeyboardShortcuts?
    private var collapseController: WindowCollapseController?
    private var cancellables = Set<AnyCancellable>()
    private var lastStateJSON: String?
    private let coordinator = VoiceModeCoordinator.shared

    func show() {
        if let window {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        let window = CustomBorderlessWindow(
            contentRect: NSRect(x: 0, y: 0, width: 620, height: 820),
            styleMask: [.borderless, .resizable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.configureCustomChromeWindow(title: "Voice Mode", releasedWhenClosed: false)
        window.contentMinSize = NSSize(width: 520, height: 560)
        window.delegate = self
        window.center()

        let configuration = BasilWebViewConfigurationFactory.makeConfiguration()
        let webView = FirstClickWebView(frame: .zero, configuration: configuration)
        configuration.userContentController.add(self, name: Self.bridgeName)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
        window.contentView = webView
        WebKitWindowChromeAppearance.apply(to: window)

        let dragView = WindowDragAreaView(leadingInteractiveWidth: Self.dragStripLeadingPassThrough, trailingInteractiveWidth: Self.dragStripTrailingPassThrough)
        dragView.translatesAutoresizingMaskIntoConstraints = false
        webView.addSubview(dragView)
        NSLayoutConstraint.activate([
            dragView.topAnchor.constraint(equalTo: webView.topAnchor),
            dragView.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
            dragView.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
            dragView.heightAnchor.constraint(equalToConstant: WebKitWindowChromeAppearance.frameInset + 44),
        ])

        keyboardShortcuts = WindowKeyboardShortcuts(window: window)
        collapseController = WindowCollapseController(window: window, compactSize: NSSize(width: 300, height: 64), fallbackExpandedSize: window.frame.size)
        self.window = window
        self.webView = webView
        loadContent(into: webView)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        AppearanceRefreshCoordinator.shared.register(self)
    }

    func dismiss() {
        guard let window else { return }
        window.close()
        cleanup()
    }

    func refreshAppearance() {
        call("onThemeChanged", ["theme": AestheticWebPayload.themePayload(), "fonts": AestheticWebPayload.fontPayload()])
    }

    // MARK: - Page loading and bridge

    private func loadContent(into webView: WKWebView) {
        guard let assetsURL = Bundle.main.resourceURL?.appendingPathComponent("VoiceModePanelAssets") else { return dismiss() }
        let entryURL = assetsURL.appendingPathComponent("src/entries/voice-mode-panel.html")
        guard FileManager.default.fileExists(atPath: entryURL.path) else { return dismiss() }
        webView.loadFileURL(entryURL, allowingReadAccessTo: assetsURL)
    }

    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        Task { @MainActor in
            guard message.name == Self.bridgeName else { return }
            handle(message.body)
        }
    }

    func handle(_ body: Any) {
        guard let message = body as? [String: Any],
              (message["protocolVersion"] as? NSNumber)?.intValue == Self.protocolVersion,
              let type = message["type"] as? String else { return }
        switch type {
        case "rendererReady":
            call("onInit", [
                "theme": AestheticWebPayload.themePayload(),
                "fonts": AestheticWebPayload.fontPayload(),
                "apiBaseUrl": APIClient.shared.baseURL,
                "wsUrl": "ws://localhost:\(APIClient.shared.currentPort)/ws",
                "state": stateSnapshot(),
            ])
            subscribeToCoordinator()
        case "dismiss":
            dismiss()
        case "minimize":
            window?.miniaturize(nil)
        case "collapse":
            collapseController?.setCollapsed(true)
        case "expand":
            collapseController?.setCollapsed(false)
        case "openExternalUrl":
            if let urlString = message["url"] as? String, let url = URL(string: urlString) {
                BridgeOpenPolicy.openExternalURL(url)
            }
        case "start":
            Task { await coordinator.start() }
        case "stop":
            Task { await coordinator.stop() }
        case "mute":
            coordinator.setMuted(true)
        case "unmute":
            coordinator.setMuted(false)
        case "startEnrollment":
            Task { await coordinator.startEnrollment() }
        case "setRouteOverride":
            guard let value = (message["value"] as? String).flatMap(VoiceRouteOverride.init(rawValue:)) else { return }
            VoiceRouteOverride.store(value)
            coordinator.refreshOutputRoute()
            pushState()
        default:
            return
        }
    }

    /// The coordinator is the source of truth. Its `@Published` properties announce a change before it lands, so each announcement is delivered on the next main-queue turn and coalesced for one frame; the snapshot is then read after the change and sent only when it differs from the last one. The microphone level is a separate pushed channel, throttled at its source, so nothing here polls.
    private func subscribeToCoordinator() {
        cancellables.removeAll()
        lastStateJSON = nil
        Publishers.MergeMany(
            coordinator.$phase.map { _ in () }.eraseToAnyPublisher(),
            coordinator.$enrollmentProgress.map { _ in () }.eraseToAnyPublisher(),
            coordinator.$lastEnrollmentResult.map { _ in () }.eraseToAnyPublisher(),
            coordinator.$outputRoute.map { _ in () }.eraseToAnyPublisher(),
            coordinator.$isMuted.map { _ in () }.eraseToAnyPublisher()
        )
        .receive(on: DispatchQueue.main)
        .debounce(for: .milliseconds(16), scheduler: DispatchQueue.main)
        .sink { [weak self] in
            MainActor.assumeIsolated { self?.pushState() }
        }
        .store(in: &cancellables)

        coordinator.inputLevelPublisher
            .receive(on: DispatchQueue.main)
            .sink { [weak self] level in
                MainActor.assumeIsolated { self?.sendMeter(level) }
            }
            .store(in: &cancellables)
    }

    private func sendMeter(_ level: Float) {
        guard level.isFinite else { return }
        webView?.evaluateJavaScript("window.basilVoiceModePanel.onMeter(\(max(0, min(level, 1))))", completionHandler: nil)
    }

    private func pushState() {
        let snapshot = stateSnapshot()
        guard let data = try? JSONSerialization.data(withJSONObject: snapshot, options: [.sortedKeys]),
              let json = String(data: data, encoding: .utf8), json != lastStateJSON else { return }
        lastStateJSON = json
        webView?.evaluateJavaScript("window.basilVoiceModePanel.onState(\(json))", completionHandler: nil)
    }

    func stateSnapshot() -> [String: Any] {
        var phase = "off"
        var detail: Any = NSNull()
        switch coordinator.phase {
        case .off: phase = "off"
        case .starting: phase = "starting"
        case .listening: phase = "listening"
        case .reconnecting: phase = "reconnecting"
        case .enrolling: phase = "enrolling"
        case .suspended(let message): phase = "suspended"; detail = message
        case .failed(let message): phase = "failed"; detail = message
        }
        var enrollment: Any = NSNull()
        if let progress = coordinator.enrollmentProgress {
            enrollment = ["seconds": progress.seconds, "targetSeconds": progress.targetSeconds, "prompt": progress.prompt]
        }
        return [
            "phase": phase,
            "phaseDetail": detail,
            "enrollment": enrollment,
            "enrollmentResult": coordinator.lastEnrollmentResult ?? NSNull(),
            "route": VoiceOutputRouteMonitor.currentEffectiveRoute().rawValue,
            "routeOverride": VoiceRouteOverride.stored().rawValue,
            "muted": coordinator.isMuted,
        ]
    }

    private func call(_ function: String, _ argument: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(argument),
              let data = try? JSONSerialization.data(withJSONObject: argument),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.basilVoiceModePanel.\(function)(\(json))", completionHandler: nil)
    }

    // MARK: - Lifecycle

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { dismiss() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { dismiss() }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        dismiss()
        return false
    }

    private func cleanup() {
        cancellables.removeAll()
        lastStateJSON = nil
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.bridgeName)
        webView?.navigationDelegate = nil
        webView = nil
        keyboardShortcuts?.cleanup()
        keyboardShortcuts = nil
        collapseController = nil
        window?.delegate = nil
        window = nil
        AppearanceRefreshCoordinator.shared.unregister(self)
    }
}
