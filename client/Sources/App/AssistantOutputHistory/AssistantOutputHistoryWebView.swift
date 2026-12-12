import AppKit
@preconcurrency import WebKit

@MainActor
final class AssistantOutputHistoryWebView: NSObject {
    let webView: WKWebView

    var onClose: (() -> Void)?
    var onMinimize: (() -> Void)?
    /// Called when the person pins the window to its desktop or lets it follow them across desktops again. Only a window that can be pinned sets it.
    var onSetWindowPinned: ((_ pinned: Bool) -> Void)?
    var onToggleChromeCollapse: ((Bool) -> Void)?
    var onRefineFromHistory: ((Int, AssistantSessionRefinementInput) -> Void)?
    var onReady: (() -> Void)?

    private(set) var hasReceivedReadyAck = false
    private(set) var dragAreaView: WindowDragAreaView?
    /// Whether the page's own header is collapsed, as the page last reported. It sets the width of the strip over the header's buttons.
    private(set) var isChromeCollapsed = false
    /// The header height the strip was last installed with, so a collapse or expand keeps it.
    private var dragAreaHeaderHeight: CGFloat = 44

    override init() {
        let configuration = BasilWebViewConfigurationFactory.makeConfiguration()
        webView = FirstClickWebView(frame: .zero, configuration: configuration)
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) {
            webView.underPageBackgroundColor = .clear
        }
        super.init()
        configuration.userContentController.add(AssistantOutputHistoryWeakScriptMessageHandler(self), name: "assistantOutputHistoryBridge")
        webView.navigationDelegate = self
    }

    /// The width of the header's leading pass-through band, which covers the window buttons. An expanded header has four 22pt buttons (close, minimize, collapse, pin) with 4pt gaps; a collapsed header has no pin, so three.
    nonisolated static func leadingInteractiveWidth(collapsed: Bool) -> CGFloat {
        collapsed ? 92 : 118
    }

    /// Installs the transparent strip over the header that drags the window, or replaces it with one that matches the header's current layout.
    func installDragArea(headerHeight: CGFloat = 44) {
        dragAreaView?.removeFromSuperview()
        dragAreaHeaderHeight = headerHeight
        let dragView = WindowDragAreaView(
            leadingInteractiveWidth: Self.leadingInteractiveWidth(collapsed: isChromeCollapsed),
            trailingInteractiveWidth: 0
        )
        dragView.translatesAutoresizingMaskIntoConstraints = false
        webView.addSubview(dragView)
        NSLayoutConstraint.activate([
            dragView.topAnchor.constraint(equalTo: webView.topAnchor),
            dragView.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
            dragView.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
            dragView.heightAnchor.constraint(equalToConstant: headerHeight),
        ])
        dragAreaView = dragView
    }

    func loadContent() {
        guard let resourceURL = Bundle.main.resourceURL else { return }
        let webAssetsFolder = resourceURL.appendingPathComponent("AssistantSessionWebAssets")
        let htmlURL = webAssetsFolder.appendingPathComponent("src/entries/assistant-output-history.html")
        guard FileManager.default.fileExists(atPath: htmlURL.path) else {
            #if DEBUG
            DevLogger.shared.error("[ASSISTANT_OUTPUT_HISTORY_WEB] Staged HTML not found at \(htmlURL.path)", context: "AssistantOutputHistoryWebView")
            #endif
            return
        }
        webView.loadFileURL(htmlURL, allowingReadAccessTo: webAssetsFolder)
    }

    func sendInit(baseUrl: String, anchoredToWidget: Bool, theme: [String: Any]) {
        let event: [String: Any] = [
            "type": "init",
            "baseUrl": baseUrl,
            "anchoredToWidget": anchoredToWidget,
            "theme": theme,
        ]
        callJS(with: event)
    }

    func sendThemeChanged(theme: [String: Any]) {
        var event = theme
        event["type"] = "themeChanged"
        callJS(with: event)
    }

    func sendHistoryUpdated() {
        callJS(with: ["type": "historyUpdated"])
    }

    func sendHistoryActionError(_ message: String) {
        callJS(with: ["type": "historyActionError", "message": message])
    }

    private func callJS(with dict: [String: Any]) {
        webView.callBasilFunction(
            "window.basilAssistantOutputHistory && window.basilAssistantOutputHistory.onEvent",
            args: [dict],
            logTag: "AssistantOutputHistoryWebView",
            logContext: "AssistantOutputHistory"
        )
    }

    fileprivate func handleScriptMessage(_ message: WKScriptMessage) {
        guard message.name == "assistantOutputHistoryBridge",
              let body = message.body as? [String: Any] else { return }
        handleBridgeBody(body)
    }

    /// Routes one decoded page message. Split from the script-message entry point so tests can drive it without a WebKit message.
    func handleBridgeBody(_ body: [String: Any]) {
        guard let type = body["type"] as? String else { return }
        switch type {
        case "historyWidgetReady":
            hasReceivedReadyAck = true
            onReady?()
        case "closeWindow":
            onClose?()
        case "minimizeWindow":
            onMinimize?()
        case "setWindowPinned":
            guard let pinned = body["pinned"] as? Bool else { return }
            onSetWindowPinned?(pinned)
        case "toggleChromeCollapse":
            let collapsed = body["collapsed"] as? Bool ?? false
            // The collapsed header has no pin button, so the strip over its buttons is narrower.
            isChromeCollapsed = collapsed
            installDragArea(headerHeight: dragAreaHeaderHeight)
            onToggleChromeCollapse?(collapsed)
        case "refineFromHistory":
            let assistantOutputId = (body["assistantOutputId"] as? Int)
                ?? (body["assistantOutputId"] as? NSNumber)?.intValue
            guard let assistantOutputId else { return }
            let input = (body["input"] as? String).flatMap(AssistantSessionRefinementInput.init(rawValue:)) ?? .voice
            onRefineFromHistory?(assistantOutputId, input)
        case "copyHistoryMarkdown":
            guard let content = body["content"] as? String else { return }
            let pasteboard = NSPasteboard.general
            pasteboard.clearContents()
            pasteboard.setString(content, forType: .string)
        case "copyHistoryRichText":
            guard let content = body["content"] as? String else { return }
            let pasteboard = NSPasteboard.general
            pasteboard.clearContents()
            let attributedString = MarkdownUtils.markdownToAttributedString(content)
            pasteboard.setString(attributedString.string, forType: .string)
            if MarkdownUtils.containsMarkdown(content),
               let rtfData = attributedString.rtf(
                from: NSRange(location: 0, length: attributedString.length),
                documentAttributes: [:]
               ) {
                pasteboard.setData(rtfData, forType: .rtf)
            }
        case "openHistoryExternalUrl":
            guard let rawURL = body["url"] as? String,
                  let url = URL(string: rawURL),
                  url.scheme == "https" || url.scheme == "http" else { return }
            NSWorkspace.shared.open(url)
        default:
            break
        }
    }
}

extension AssistantOutputHistoryWebView: WKNavigationDelegate {}

private final class AssistantOutputHistoryWeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: AssistantOutputHistoryWebView?
    init(_ target: AssistantOutputHistoryWebView) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.handleScriptMessage(message)
    }
}
