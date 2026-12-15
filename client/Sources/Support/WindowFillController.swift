import AppKit

/// Fills a resizable window to the visible area of its screen and restores it, the way a title bar's double-click zoom does for a standard window.
///
/// Borderless windows have no title bar for macOS to attach that behavior to, so a window's drag strip calls ``performDoubleClickAction(_:)`` instead. The controller keeps no delegate state: a window counts as filled only while its frame still equals the frame the fill produced, so moving or resizing it by hand makes the next double-click fill it again instead of snapping back to a stale frame.
final class WindowFillController {
    /// What a double-click on the drag strip does, from the system setting "Double-click a window's title bar to".
    enum DoubleClickAction: Equatable {
        case fill
        case minimize
        case none
    }

    /// How far a frame may differ from the filled frame, in points, and still count as filled. Window frames can land a fraction of a point off the target after an animated reframe.
    static let filledFrameTolerance: CGFloat = 2

    @MainActor
    private static let controllersByWindow = NSMapTable<NSWindow, WindowFillController>.weakToStrongObjects()

    /// Shared per-window fill controller so drag overlays reinstalled on collapse/expand preserve the window's fill and restore state.
    @MainActor
    static func shared(for window: NSWindow) -> WindowFillController {
        if let existing = controllersByWindow.object(forKey: window) {
            return existing
        }
        let controller = WindowFillController(window: window)
        controllersByWindow.setObject(controller, forKey: window)
        return controller
    }

    /// Whether `window` is currently filled by its shared controller.
    @MainActor
    static func isWindowFilled(_ window: NSWindow) -> Bool {
        controllersByWindow.object(forKey: window)?.isFilled == true
    }

    private weak var window: NSWindow?
    private var restoreFrame: NSRect?
    private var filledFrame: NSRect?
    /// True from the start of a fill or restore until its animation completes; toggles in that span are ignored.
    private(set) var isAnimating = false

    init(window: NSWindow) {
        self.window = window
    }

    /// Whether the window is currently at the frame the last fill produced.
    var isFilled: Bool {
        guard let window else { return false }
        return Self.isFilled(current: window.frame, filled: filledFrame)
    }

    /// Performs the action the user chose in System Settings for a double-click on a window's title area. Ignored while the window is collapsed to a compact bar.
    @MainActor
    func performDoubleClickAction(_ action: DoubleClickAction = WindowFillController.systemDoubleClickAction()) {
        guard let window, !WindowCollapseController.isWindowCollapsed(window) else { return }
        switch action {
        case .fill: toggleFill()
        case .minimize: window.miniaturize(nil)
        case .none: break
        }
    }

    /// Fills the window's screen, or restores the frame it had before the fill. Ignored while a previous fill or restore is still animating, or when the window is non-resizable, fixed-size, or collapsed.
    @MainActor
    func toggleFill() {
        guard let window, !isAnimating else { return }
        guard window.styleMask.contains(.resizable),
              !WindowCollapseController.isWindowCollapsed(window),
              !(window.minSize.width == window.maxSize.width && window.minSize.height == window.maxSize.height) else {
            return
        }
        let target: NSRect
        if isFilled, let restoreFrame {
            let visibleFrames = NSScreen.screens.map(\.visibleFrame)
            guard let fallback = (window.screen ?? NSScreen.main)?.visibleFrame ?? visibleFrames.first else { return }
            target = Self.restoreTarget(saved: restoreFrame, visibleFrames: visibleFrames, fallbackVisibleFrame: fallback)
            self.restoreFrame = nil
            filledFrame = nil
        } else {
            guard let visibleFrame = (window.screen ?? NSScreen.main)?.visibleFrame else { return }
            target = Self.fillTarget(visibleFrame: visibleFrame, minSize: window.minSize, maxSize: window.maxSize)
            restoreFrame = window.frame
            filledFrame = target
        }
        animate(window, to: target)
    }

    /// Uses the animator proxy rather than the blocking `setFrame(_:display:animate:)`, which starves the main run loop so a hosted WKWebView cannot paint the new area until the animation ends. Same reasoning as the expand path in `WindowChromeCollapse`.
    private func animate(_ window: NSWindow, to target: NSRect) {
        isAnimating = true
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = window.animationResizeTime(target)
            context.allowsImplicitAnimation = true
            window.animator().setFrame(target, display: true)
        }, completionHandler: { [weak self] in
            self?.isAnimating = false
        })
    }

    // MARK: - Pure frame and setting logic

    /// The frame that fills `visibleFrame`, limited to the window's own size limits and anchored to the top-left of the visible area.
    static func fillTarget(visibleFrame: NSRect, minSize: NSSize, maxSize: NSSize) -> NSRect {
        let width = min(visibleFrame.width, max(maxSize.width, minSize.width))
        let height = min(visibleFrame.height, max(maxSize.height, minSize.height))
        return NSRect(x: visibleFrame.minX, y: visibleFrame.maxY - height, width: width, height: height)
    }

    /// Whether `current` is the frame a fill produced, within ``filledFrameTolerance``.
    static func isFilled(current: NSRect, filled: NSRect?) -> Bool {
        guard let filled else { return false }
        let tolerance = filledFrameTolerance
        return abs(current.minX - filled.minX) <= tolerance
            && abs(current.minY - filled.minY) <= tolerance
            && abs(current.width - filled.width) <= tolerance
            && abs(current.height - filled.height) <= tolerance
    }

    /// The frame to restore to. A saved frame whose center is still on some screen is used as saved. If its screen has gone away, the frame is clamped into `fallbackVisibleFrame` so the window cannot come back off screen.
    static func restoreTarget(saved: NSRect, visibleFrames: [NSRect], fallbackVisibleFrame: NSRect) -> NSRect {
        let center = NSPoint(x: saved.midX, y: saved.midY)
        if visibleFrames.contains(where: { $0.contains(center) }) {
            return saved
        }
        let width = min(saved.width, fallbackVisibleFrame.width)
        let height = min(saved.height, fallbackVisibleFrame.height)
        return NSRect(
            x: min(max(saved.minX, fallbackVisibleFrame.minX), fallbackVisibleFrame.maxX - width),
            y: min(max(saved.minY, fallbackVisibleFrame.minY), fallbackVisibleFrame.maxY - height),
            width: width,
            height: height
        )
    }

    /// Reads the system's double-click setting. macOS 14 and later store `AppleActionOnDoubleClick` ("Maximize", "Minimize" or "None"); earlier versions stored the boolean `AppleMiniaturizeOnDoubleClick`. With neither set, macOS zooms.
    static func systemDoubleClickAction(defaults: UserDefaults = .standard) -> DoubleClickAction {
        actionForSetting(
            actionOnDoubleClick: defaults.string(forKey: "AppleActionOnDoubleClick"),
            miniaturizeOnDoubleClick: defaults.object(forKey: "AppleMiniaturizeOnDoubleClick") as? Bool
        )
    }

    static func actionForSetting(actionOnDoubleClick: String?, miniaturizeOnDoubleClick: Bool?) -> DoubleClickAction {
        switch actionOnDoubleClick {
        case "Maximize": return .fill
        case "Minimize": return .minimize
        case "None": return .none
        default: return miniaturizeOnDoubleClick == true ? .minimize : .fill
        }
    }
}
