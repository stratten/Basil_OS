import AppKit

/// Shared per-window collapse/expand controller. Wraps `WindowChromeCollapse`
/// (the geometry engine) plus the small piece of state every existing
/// collapsible window controller previously duplicated by hand
/// (`collapseState`, `isCollapsed`, and a named toggle method). Constructing
/// one of these for a given `NSWindow` is the single "enable collapse for
/// this window" switch; a window that should never collapse simply never
/// constructs one.
@MainActor
final class WindowCollapseController {
    private static let controllersByWindow = NSMapTable<NSWindow, WindowCollapseController>.weakToWeakObjects()

    private weak var window: NSWindow?
    private var state: WindowChromeCollapse.State?
    private let compactSize: NSSize
    private let fallbackExpandedSize: NSSize
    private let textScaleProvider: () -> Double

    /// Whether the given window is currently collapsed by a `WindowCollapseController`.
    static func isWindowCollapsed(_ window: NSWindow) -> Bool {
        controllersByWindow.object(forKey: window)?.isCollapsed == true
    }

    /// Whether the window is currently collapsed. Callers that need to
    /// suppress frame-size persistence while collapsed (as
    /// `ConversationWindowController` does today) should check this before
    /// saving `window.frame.size`.
    private(set) var isCollapsed = false

    /// - Parameters:
    ///   - window: The window this controller collapses/expands in place.
    ///   - compactSize: Preferred collapsed size. The width is clamped to
    ///     the window's current width at collapse time, matching every
    ///     existing hand-rolled implementation (`min(window.frame.width,
    ///     compactWidth)`), so a narrower window never collapses wider than
    ///     it already was.
    ///   - fallbackExpandedSize: Size to restore to if no prior expanded
    ///     frame was recorded (mirrors `WindowChromeCollapse.expand`'s own
    ///     `fallbackSize` parameter).
    ///   - textScaleProvider: The app-wide text size read each time the
    ///     window collapses. The constructor's `compactSize` is a 100%-text
    ///     size, so it is scaled by it; without that, enlarged text is cut
    ///     off in a compact bar that kept its 100% footprint.
    init(
        window: NSWindow,
        compactSize: NSSize,
        fallbackExpandedSize: NSSize,
        textScaleProvider: @escaping () -> Double = { AestheticSystem.textScale }
    ) {
        self.window = window
        self.compactSize = compactSize
        self.fallbackExpandedSize = fallbackExpandedSize
        self.textScaleProvider = textScaleProvider
        Self.controllersByWindow.setObject(self, forKey: window)
    }

    /// - Parameters:
    ///   - preferredCompactSize: Overrides the constructor's `compactSize`
    ///     for this call only. Pass this when the caller (e.g. a
    ///     React-driven resize request) knows a better collapsed size than
    ///     the fixed default. A size passed here is used as given (the
    ///     caller already accounts for the text size); when `nil`, the
    ///     constructor's compact size is scaled for the current text size.
    ///   - fallbackExpandedSize: Overrides the constructor's
    ///     `fallbackExpandedSize` for this expand call only. Ignored when
    ///     `collapsed` is `true`.
    func setCollapsed(
        _ collapsed: Bool,
        preferredCompactSize: NSSize? = nil,
        fallbackExpandedSize: NSSize? = nil,
        animated: Bool = true
    ) {
        guard let window else { return }
        let wasCollapsed = isCollapsed
        isCollapsed = collapsed
        if collapsed {
            let requestedSize = preferredCompactSize
                ?? TextScaleStep.scaledSize(compactSize, scale: textScaleProvider())
            // A window that is already collapsed may grow to the requested size, for example when the text size changes while it is collapsed; only a window collapsing from expanded is kept from becoming wider than it was.
            let clampedSize = NSSize(
                width: wasCollapsed ? requestedSize.width : min(window.frame.width, requestedSize.width),
                height: requestedSize.height
            )
            if animated {
                WindowChromeCollapse.collapse(window: window, preferredCompactSize: clampedSize, state: &state)
            } else {
                WindowChromeCollapse.collapseWithoutAnimation(window: window, preferredCompactSize: clampedSize, state: &state)
            }
        } else {
            let resolvedFallback = fallbackExpandedSize ?? self.fallbackExpandedSize
            WindowChromeCollapse.expand(window: window, state: &state, fallbackSize: resolvedFallback, overrideSize: fallbackExpandedSize, animated: animated)
        }
    }

    func toggle() {
        setCollapsed(!isCollapsed)
    }
}
