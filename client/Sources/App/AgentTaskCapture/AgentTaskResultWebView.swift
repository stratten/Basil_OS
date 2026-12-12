import AppKit
import PDFKit
import SwiftUI
@preconcurrency import WebKit

enum AgentTaskResultResizeIntent: String {
    case content
    case collapsed
    case expanded
    case layout
}

struct AgentTaskResultResizeRequest {
    let size: NSSize
    let intent: AgentTaskResultResizeIntent
    let minimumWidth: CGFloat?
}

/// Hosts the React-based agentTask result widget via WKWebView.
/// Handles bidirectional communication between Swift and the web layer.
@MainActor
final class AgentTaskResultWebView: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let instanceId = UUID().uuidString
    let webView: WKWebView
    private let userContentController: WKUserContentController
    var dragAreaView: WindowDragAreaView?
    /// Set by the window that hosts this view when it is a normal resizable window; a double-click on the header strip then calls it, so it can fill its screen. It may be set before or after ``installDragArea()``. While it is nil the strip keeps its plain drag behavior.
    var onDragAreaDoubleClick: (() -> Void)? {
        didSet { dragAreaView?.onDoubleClick = onDragAreaDoubleClick }
    }
    private var dragAreaHeightConstraint: NSLayoutConstraint?
    var hasReceivedReadyAck = false
    var initRetryGeneration = UUID()
    let maxInitAckRetries = 20
    var filePreviewCoordinator: NativeArtifactFilePreviewCoordinator!
    
    var onClose: (() -> Void)?
    var onMinimize: (() -> Void)?
    /// Called when the person pins the window to its desktop or unpins it. Only a window that can be pinned sets it.
    var onSetWindowPinned: ((_ pinned: Bool) -> Void)?
    var onReady: (() -> Void)?
    var onResize: ((AgentTaskResultResizeRequest) -> Void)?
    var onStartFollowUpCapture: ((_ rootTaskId: String, _ previousTaskId: String?) -> Void)?
    var onStopFollowUpCapture: (() -> Void)?
    var onCancelFollowUpCapture: (() -> Void)?
    /// Offered every native file drop before it goes to the web layer. Returns true when a follow-up recording took the files, so they attach to the audio request instead of the text follow-up box. See ``routeFileDropsToFollowUpCapture(activeCapture:)``.
    var followUpCaptureDropSink: (([String]) -> Bool)?
    var onRemoveFollowUpCaptureReference: ((_ index: Int) -> Void)?
    var onStartNewAgentTaskCapture: ((_ preGeneratedId: String) -> Void)?
    var onStopNewAgentTaskCapture: (() -> Void)?
    var onCancelNewAgentTaskCapture: (() -> Void)?
    var onStartRefinementRecording: (() -> Void)?
    var onStopRefinementRecording: (() -> Void)?
    var onCancelRunningAgentTask: ((_ agentTaskId: String) -> Void)?
    var onReportAgentTaskCancellationStage: ((_ agentTaskId: String, _ stage: String) -> Void)?
    var onOpenDetachedAgentTask: ((_ rootTaskId: String) -> Void)?
    var onOpenAgentTaskOrigin: ((_ originType: String, _ originId: String) -> Void)?
    var onAgentStatusChanged: ((_ agentTaskId: String?, _ isProcessing: Bool, _ hasResult: Bool, _ isTerminal: Bool, _ supportsFollowUp: Bool) -> Void)?
    var onFocusedAgentTaskCompleted: (() -> Void)?
    /// A task other than the focused one finished a turn while the widget was collapsed.
    var onUnfocusedAgentTaskCompleted: (() -> Void)?
    var onValidationRunFocused: ((AgentTaskValidationRunFocusState) -> Void)?
    var lastReportedFocusedAgentStatus: (agentTaskId: String?, isProcessing: Bool)?
    /// The "approve every command?" questions this window's auto-approve switches have asked and not yet had answered. The page draws each one beside its switch; see ``TaskAutoApproveConfirmationBroker``.
    lazy var taskAutoApproveConfirmations = TaskAutoApproveConfirmationBroker { [weak self] requestId, prompt in
        self?.callJS(
            "window.basilAgentTask.onTaskAutoApproveConfirmationRequested",
            args: ["requestId": requestId, "title": prompt.title, "message": prompt.message]
        )
    }
    
    var initiallyProcessing: Bool = false
    var initialAgentTaskId: String?
    var initialAgentTask: String?
    var initialReferencePaths: [URL] = []
    var initialSidebarExpanded: Bool = false
    var detachedRootTaskId: String?
    var isEmbedded: Bool = false
    /// The window's pin state, sent with the init message. Nil means this window cannot be pinned, so the page draws no pin button.
    var initialWindowPinned: Bool?
    
    override init() {
        let configuration = BasilWebViewConfigurationFactory.makeConfiguration()
        
        let consoleScript = WKUserScript(
            source: """
                (function() {
                    var originalLog = console.log;
                    var originalError = console.error;
                    var originalWarn = console.warn;
                    console.log = function() {
                        window.webkit.messageHandlers.jsLog.postMessage({level: 'log', message: Array.from(arguments).join(' ')});
                        originalLog.apply(console, arguments);
                    };
                    console.error = function() {
                        window.webkit.messageHandlers.jsLog.postMessage({level: 'error', message: Array.from(arguments).join(' ')});
                        originalError.apply(console, arguments);
                    };
                    console.warn = function() {
                        window.webkit.messageHandlers.jsLog.postMessage({level: 'warn', message: Array.from(arguments).join(' ')});
                        originalWarn.apply(console, arguments);
                    };
                    window.onerror = function(msg, url, line, col, error) {
                        window.webkit.messageHandlers.jsLog.postMessage({level: 'error', message: 'JS Error: ' + msg + ' at ' + url + ':' + line + ':' + col});
                        return false;
                    };
                })();
                """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false
        )
        configuration.userContentController.addUserScript(consoleScript)

        // Registered once, scoped to the filesystem root rather than a
        // single artifact's directory: this webview is long-lived and
        // shared across every agent task/artifact opened in this window,
        // and WebKit only allows setting a URL scheme handler before the
        // WKWebView is created -- it cannot be re-scoped per artifact the
        // way the detached AgentTaskLocalWebPreviewWindow does. This matches
        // the existing, already-unscoped native file-read path used by
        // AgentTaskFilePreviewWindow, so it is not a new security posture.
        let inlinePreviewSchemeHandler = LocalPreviewFileSchemeHandler(allowedDirectory: URL(fileURLWithPath: "/"))
        configuration.setURLSchemeHandler(inlinePreviewSchemeHandler, forURLScheme: "basil-inline-preview")

        let webView = FirstClickWebView(frame: .zero, configuration: configuration)
        self.webView = webView
        self.userContentController = configuration.userContentController
        
        super.init()
        
        let contentController = configuration.userContentController
        contentController.add(self, name: "agentTaskBridge")
        contentController.add(self, name: "jsLog")
        
        webView.navigationDelegate = self
        
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) {
            webView.underPageBackgroundColor = .clear
        }

        filePreviewCoordinator = NativeArtifactFilePreviewCoordinator(
            emit: { [weak self] name, payload in
                self?.callJS("window.basilAgentTask.\(name)", args: payload)
            },
            hostView: { [weak self] in self?.webView ?? NSView() }
        )

        // Funnel native file drops through the same JS callback the file
        // picker uses (``window.basilAgentTask.onFilesPicked``). Both the
        // ScheduledAgentTaskDetail Attached Files editor and TextFollowUp
        // already register handlers on that channel, so this single wiring
        // makes drag-and-drop work in every drop-target React surface
        // without needing per-component bridge plumbing.
        // While a follow-up is being recorded the files belong to that recording, so the drop sink gets first refusal.
        webView.onFilesDropped = { [weak self] paths in
            self?.deliverDroppedFiles(paths)
        }
        // Files a drag source only promised are saved into the focused task's workspace folder and then attached the same way.
        webView.onFilePromisesDropped = { [weak self] receivers in
            self?.receivePromisedFiles(receivers)
        }
    }
    
    func installDragArea() {
        // 44 is only a pre-layout fallback (matches the CSS `.widget-header`
        // height once fonts/theme are applied). ``updateDragAreaHeight`` below
        // corrects it once React measures and reports the real header height,
        // mirroring how AgentTaskFilePreviewWindow's `chromeHeight` is
        // corrected via `reportFilePreviewChromeHeight`. Without this
        // correction, a header shorter than 44 on first paint lets the
        // drag strip's bottom edge bleed into the sidebar's own header row,
        // where a mousedown starts a native window drag instead of reaching
        // the sidebar toggle button's click handler.
        let headerHeight: CGFloat = 44
        let dragView = WindowDragAreaView()
        dragView.translatesAutoresizingMaskIntoConstraints = false
        dragView.onDoubleClick = onDragAreaDoubleClick
        webView.addSubview(dragView)
        let heightConstraint = dragView.heightAnchor.constraint(equalToConstant: headerHeight)
        NSLayoutConstraint.activate([
            dragView.topAnchor.constraint(equalTo: webView.topAnchor),
            dragView.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
            dragView.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
            heightConstraint,
        ])
        self.dragAreaView = dragView
        self.dragAreaHeightConstraint = heightConstraint
    }

    /// Invoked when React reports the real, laid-out height of
    /// `.widget-header` via the `widgetHeaderHeight` bridge message.
    func updateDragAreaHeight(_ height: CGFloat) {
        guard height > 0, dragAreaHeightConstraint?.constant != height else { return }
        dragAreaHeightConstraint?.constant = height
    }

    /// Invoked when React reports, via the `widgetHeaderDragGeometry` bridge message, how far down the window a mouse-down drags it and which horizontal spans must stay clickable. Ranges that are empty or reversed are dropped, so a bad report can never make the whole header inert or crash the overlay.
    func updateDragAreaGeometry(height: CGFloat, interactiveRanges: [(start: CGFloat, end: CGFloat)], interactiveHeight: CGFloat? = nil) {
        updateDragAreaHeight(height)
        dragAreaView?.setInteractiveRanges(interactiveRanges, interactiveHeight: interactiveHeight)
    }
    
    func prepareEmbeddedPresentation() {
        isEmbedded = true
        userContentController.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.agentTaskEmbedded = 'true';",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        // An embedded pane has no window chrome of its own, so it never plays the blueprint reveal. The page also skips embedded frames itself; this keeps the flag consistent with that.
        userContentController.addUserScript(WKUserScript(
            source: BlueprintRevealPolicy.firstPaintScriptSource(enabled: false),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
    }

    func loadContent() {
        guard let resourceURL = Bundle.main.resourceURL else {
            #if DEBUG
            DevLogger.shared.error("[AgentTaskResultWebView] Could not get bundle resource URL", context: "AgentTaskCapture")
            #endif
            return
        }
        
        let webAssetsFolder = resourceURL.appendingPathComponent("AgentTaskWebAssets")
        let htmlURL = webAssetsFolder.appendingPathComponent("src/entries/agent-task-result.html")
        
        #if DEBUG
        DevLogger.shared.info("[AgentTaskResultWebView \(instanceId)] Loading HTML from: \(htmlURL.path)", context: "AgentTaskCapture")
        #endif
        
        if FileManager.default.fileExists(atPath: htmlURL.path) {
            webView.loadFileURL(htmlURL, allowingReadAccessTo: webAssetsFolder)
        } else {
            #if DEBUG
            DevLogger.shared.error("[AgentTaskResultWebView \(instanceId)] HTML file NOT found at: \(htmlURL.path)", context: "AgentTaskCapture")
            #endif
        }
    }

    func tearDown() {
        taskAutoApproveConfirmations.denyAll()
        filePreviewCoordinator.tearDown()
        initRetryGeneration = UUID()
        hasReceivedReadyAck = true
        webView.navigationDelegate = nil
        userContentController.removeScriptMessageHandler(forName: "agentTaskBridge")
        userContentController.removeScriptMessageHandler(forName: "jsLog")
    }
}
