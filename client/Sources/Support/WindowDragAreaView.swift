import AppKit

/// Transparent overlay that sits on top of a WKWebView header area to enable window dragging and double-click fill/restore. WKWebView's internal subviews consume mouse events before a WKWebView subclass override can intercept them, so an overlay is used instead. Returns nil from `hitTest` for button/bubble areas to let clicks pass through.
class WindowDragAreaView: NSView {
    private let leadingInteractiveWidth: CGFloat
    private let trailingInteractiveWidth: CGFloat

    /// Horizontal spans, in this view's coordinates, that pass clicks through to the page. When the page has reported them they replace the fixed leading and trailing widths, so the overlay follows what the header actually contains (for example a collapsed widget with no run active has nothing clickable on its right).
    var interactiveRanges: [Range<CGFloat>]?

    /// How far down from the top of the strip the reported spans reach. Below it the same horizontal span drags the window, so text under the window controls (the collapsed task title and status) moves the window when it is grabbed. Nil, as before any report or when the page sent none, means the spans apply at every height.
    var interactiveHeight: CGFloat?

    /// Whether a double-click on the strip automatically invokes the window's shared ``WindowFillController`` when ``onDoubleClick`` is nil and the host window is resizable. Compact dialogs and floating mini-panels that should stay small even when resizable opt out by setting this to `false`.
    var enablesDoubleClickFill: Bool

    /// Replaces the interactive spans with the ones the page reported. Spans that are empty, reversed, or start left of the view are dropped, so a bad report can never make the whole header inert or crash the overlay. A height that is not positive is ignored, which keeps the spans applying at every height.
    func setInteractiveRanges(_ reported: [(start: CGFloat, end: CGFloat)], interactiveHeight reportedHeight: CGFloat? = nil) {
        interactiveRanges = reported
            .filter { $0.start >= 0 && $0.end > $0.start }
            .map { $0.start..<$0.end }
        interactiveHeight = reportedHeight.flatMap { $0 > 0 ? $0 : nil }
    }

    init(
        leadingInteractiveWidth: CGFloat = 120,
        trailingInteractiveWidth: CGFloat = 136,
        enablesDoubleClickFill: Bool = true
    ) {
        self.leadingInteractiveWidth = leadingInteractiveWidth
        self.trailingInteractiveWidth = trailingInteractiveWidth
        self.enablesDoubleClickFill = enablesDoubleClickFill
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) {
        self.leadingInteractiveWidth = 120
        self.trailingInteractiveWidth = 136
        self.enablesDoubleClickFill = true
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

    /// Optional override called for a double-click on the strip instead of the default fill/restore action or a drag start.
    var onDoubleClick: (() -> Void)?

    /// Resolves which action the default double-click fill handler performs; defaults to the macOS System Settings title-bar double-click preference.
    var doubleClickActionProvider: () -> WindowFillController.DoubleClickAction = {
        WindowFillController.systemDoubleClickAction()
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        if event.clickCount == 2 {
            if let onDoubleClick {
                onDoubleClick()
                return
            }
            if enablesDoubleClickFill, let window, window.styleMask.contains(.resizable) {
                WindowFillController.shared(for: window).performDoubleClickAction(doubleClickActionProvider())
                return
            }
        }
        window?.performDrag(with: event)
    }
}
