import AppKit
@preconcurrency import WebKit

func performAgentTaskRESTCancellation(
    agentTaskId: String,
    cancel: ((String) async throws -> Void)? = nil
) async throws {
    if let cancel {
        try await cancel(agentTaskId)
        return
    }
    _ = try await APIClient.shared.cancelAgentTaskSession(
        agentTaskId: agentTaskId,
        reason: "User requested cancellation"
    )
}

func decodeAgentTaskCancellationIdentifier(from body: Any) -> String? {
    guard let message = body as? [String: Any],
          message["type"] as? String == "cancelRunningAgentTask",
          let agentTaskId = message["agentTaskId"] as? String,
          !agentTaskId.isEmpty else {
        return nil
    }
    return agentTaskId
}

/// Transparent overlay that sits on top of the WKWebView header area to enable
/// window dragging. WKWebView's internal subviews consume mouse events before
/// a WKWebView subclass override can intercept them, so we use an overlay instead.
/// Returns nil from hitTest for button/bubble areas to let clicks pass through.
class WindowDragAreaView: NSView {
    private let leadingInteractiveWidth: CGFloat
    private let trailingInteractiveWidth: CGFloat

    /// Horizontal spans, in this view's coordinates, that pass clicks through to the page. When the page has reported them they replace the fixed leading and trailing widths, so the overlay follows what the header actually contains (for example a collapsed widget with no run active has nothing clickable on its right).
    var interactiveRanges: [Range<CGFloat>]?

    /// How far down from the top of the strip the reported spans reach. Below it the same horizontal span drags the window, so text under the window controls (the collapsed task title and status) moves the window when it is grabbed. Nil, as before any report or when the page sent none, means the spans apply at every height.
    var interactiveHeight: CGFloat?

    /// Replaces the interactive spans with the ones the page reported. Spans that are empty, reversed, or start left of the view are dropped, so a bad report can never make the whole header inert or crash the overlay. A height that is not positive is ignored, which keeps the spans applying at every height.
    func setInteractiveRanges(_ reported: [(start: CGFloat, end: CGFloat)], interactiveHeight reportedHeight: CGFloat? = nil) {
        interactiveRanges = reported
            .filter { $0.start >= 0 && $0.end > $0.start }
            .map { $0.start..<$0.end }
        interactiveHeight = reportedHeight.flatMap { $0 > 0 ? $0 : nil }
    }

    init(leadingInteractiveWidth: CGFloat = 120, trailingInteractiveWidth: CGFloat = 136) {
        self.leadingInteractiveWidth = leadingInteractiveWidth
        self.trailingInteractiveWidth = trailingInteractiveWidth
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) {
        self.leadingInteractiveWidth = 120
        self.trailingInteractiveWidth = 136
        super.init(coder: coder)
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    
    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = point
        guard bounds.contains(local) else { return nil }
        if let interactiveRanges {
            // `local.y` runs down from the top of the strip, the way the web view's own coordinates do.
            let withinInteractiveBand = interactiveHeight.map { local.y < $0 } ?? true
            return withinInteractiveBand && interactiveRanges.contains(where: { $0.contains(local.x) }) ? nil : self
        }
        if local.x < leadingInteractiveWidth || local.x >= bounds.width - trailingInteractiveWidth {
            return nil
        }
        return self
    }
    
    /// Called for a double-click on the strip instead of starting a drag. A borderless window has no title bar for macOS to give double-click zoom to, so a resizable window sets this to fill its screen (see ``WindowFillController``). Left nil, a double-click is an ordinary drag start, as before.
    var onDoubleClick: (() -> Void)?

    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        if event.clickCount == 2, let onDoubleClick {
            onDoubleClick()
            return
        }
        window?.performDrag(with: event)
    }
}

/// WKWebView subclass that accepts first-mouse clicks so the user doesn't have
/// to click twice (once to focus, once to interact) when the web view is inactive.
class FirstClickWebView: WKWebView {
    override init(frame frameRect: NSRect, configuration: WKWebViewConfiguration) {
        PlainTextPasteWebSupport.install(in: configuration.userContentController)
        let themeBootstrapScript = AestheticWebPayload.documentStartThemeBootstrapScript()
        if !themeBootstrapScript.isEmpty {
            configuration.userContentController.addUserScript(
                WKUserScript(
                    source: themeBootstrapScript,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true
                )
            )
        }
        super.init(frame: frameRect, configuration: configuration)
        // Without these types a drag whose files are only promised is not offered to this view as something it can take.
        registerForDraggedTypes(NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) })
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        super.mouseDown(with: event)
    }

    /// Invoked from ``performDragOperation`` whenever the user drops one or
    /// more files/folders onto the web view. The host (``AgentTaskResultWebView``)
    /// wires this to the JS bridge's ``onFilesPicked`` callback so React
    /// surfaces — ``TextFollowUp`` and the Attached Files editor in
    /// ``ScheduledAgentTaskDetail`` — receive absolute paths.
    ///
    /// This indirection exists because WebKit's HTML5 drop event does NOT
    /// expose absolute paths via ``File.path`` (that's an Electron
    /// extension, not a WKWebView one), so the JS-side handlers were
    /// silently receiving empty path arrays on every drop. Reading the
    /// pasteboard at the AppKit layer is the only way to recover them.
    var onFilesDropped: (([String]) -> Void)?

    /// Invoked instead of ``onFilesDropped`` when the drag carries file promises rather than file URLs: the source (Mail, Photos, a browser) writes the file only when asked, and the receivers are how it is asked. Only a host that has somewhere to keep the files sets this; with no handler a promise-only drop attaches nothing, as before.
    var onFilePromisesDropped: (([NSFilePromiseReceiver]) -> Void)?

    /// For a web view that hosts another web view as a native subview (the Board's Agents and Meetings tabs). AppKit hands a drag over that subview to this outer view, so the inner page never sees it: no "Drop files here" overlay, and the drop reaches this view's own handler, which has no composer armed for it. Returning the inner view for a drag location passes the whole drag session on to it; returning nil keeps this view's own handling.
    var embeddedDragDestination: ((NSDraggingInfo) -> NSView?)?

    /// The inner view the current drag session is being passed to, so it can be told when the drag moves away from it or ends.
    private weak var forwardedDragView: NSView?

    private func forwardTarget(for sender: NSDraggingInfo) -> NSView? {
        guard let target = embeddedDragDestination?(sender), target !== self else { return nil }
        return target
    }

    /// Moves the session to whichever view now owns the drag location, telling the previous inner view it was left. Returns the inner view, or nil when this view handles the drag itself.
    private func retargetForwardedDrag(for sender: NSDraggingInfo) -> NSView? {
        let target = forwardTarget(for: sender)
        if let previous = forwardedDragView, previous !== target {
            (previous as NSDraggingDestination).draggingExited?(sender)
        }
        forwardedDragView = target
        return target
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        if let target = retargetForwardedDrag(for: sender) {
            return (target as NSDraggingDestination).draggingEntered?(sender) ?? []
        }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        let previous = forwardedDragView
        if let target = retargetForwardedDrag(for: sender) {
            if target === previous {
                return (target as NSDraggingDestination).draggingUpdated?(sender) ?? []
            }
            return (target as NSDraggingDestination).draggingEntered?(sender) ?? []
        }
        if previous != nil { return super.draggingEntered(sender) }
        return super.draggingUpdated(sender)
    }

    override func draggingExited(_ sender: NSDraggingInfo?) {
        if let target = forwardedDragView {
            forwardedDragView = nil
            (target as NSDraggingDestination).draggingExited?(sender)
            return
        }
        super.draggingExited(sender)
    }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if let target = forwardedDragView {
            return (target as NSDraggingDestination).prepareForDragOperation?(sender) ?? false
        }
        return super.prepareForDragOperation(sender)
    }

    override func concludeDragOperation(_ sender: NSDraggingInfo?) {
        if let target = forwardedDragView {
            forwardedDragView = nil
            (target as NSDraggingDestination).concludeDragOperation?(sender)
            return
        }
        super.concludeDragOperation(sender)
    }

    override func draggingEnded(_ sender: NSDraggingInfo) {
        forwardedDragView = nil
        super.draggingEnded(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if let target = forwardedDragView {
            return (target as NSDraggingDestination).performDragOperation?(sender) ?? false
        }
        let pb = sender.draggingPasteboard
        if pb.types?.contains(.fileURL) == true,
           let urls = pb.readObjects(forClasses: [NSURL.self], options: nil) as? [URL],
           !urls.isEmpty {
            // A file reference URL (file:///.file/id=...), which some drag sources put on the pasteboard, has a meaningless `path`. `filePathURL` turns it into the real location, and leaves an ordinary file URL as it is.
            let paths = urls.map { (($0 as NSURL).filePathURL ?? $0).path }
            DevLogger.shared.info("File drop: \(paths.count) file(s) read from the pasteboard, handler \(onFilesDropped == nil ? "missing" : "attached")", context: "FileDrop")
            onFilesDropped?(paths)
            // Intentionally fall through to ``super`` so WebKit still fires
            // a JS ``drop`` event. React's drag-target components rely on
            // that event to clear their "Drop files here" highlight; they
            // harmlessly ignore the (unsupported) ``file.path`` lookup
            // because path delivery now happens through the bridge above.
        } else if let receivers = pb.readObjects(forClasses: [NSFilePromiseReceiver.self], options: nil) as? [NSFilePromiseReceiver],
                  !receivers.isEmpty,
                  let onFilePromisesDropped {
            DevLogger.shared.info("File drop: \(receivers.count) file promise source(s) read from the pasteboard", context: "FileDrop")
            onFilePromisesDropped(receivers)
        } else {
            // A drop with no file URL attaches nothing. Naming what it did carry (file promises from Mail, Photos or a browser, or plain image data) is what tells a drag source Basil cannot read from a drop that never arrived.
            let types = (pb.types ?? []).map(\.rawValue).joined(separator: ", ")
            DevLogger.shared.info("File drop: nothing attached, no file URL on the pasteboard (types: \(types.isEmpty ? "none" : types))", context: "FileDrop")
        }
        return super.performDragOperation(sender)
    }
}

