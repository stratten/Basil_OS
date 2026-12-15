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

