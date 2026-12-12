import AppKit

/// Whether a floating widget window applies the transparent chrome (no shadow, non-opaque, clear background) itself.
///
/// Windows that later call `WebKitWindowChromeAppearance.apply(to:)` use `.inherited`, because that helper sets the same triple.
enum FloatingWidgetTransparency {
    case inherited
    case clearWithoutShadow
}

/// Where one of Basil's windows stands in the stack of Basil windows.
///
/// Windows in the same tier stack by recency, as windows at one level always do. A higher tier stays above every lower one, so the meeting notification is never hidden by a task window and the transcription widget stays visible while you work.
enum BasilWindowTier {
    /// An urgent notification. It sits one level below `.modalPanel`, so it covers every Basil window but never an open or save dialog, which `FilePanelAppearance` raises to `.modalPanel`.
    case alert
    /// A small status surface that should stay in sight while you work in another window, such as the transcription widget.
    case glanceable
    /// A window you work in: agent tasks, the Home board, conversations, and meetings. It floats above other windows and, unless the person pins it, follows them across every desktop.
    case workspace
    /// A workspace window the person has pinned to one desktop. It stacks with ordinary application windows, so other windows can cover it. See ``NSWindow/applyDesktopPin(_:)``.
    case pinned

    var level: NSWindow.Level {
        switch self {
        case .alert:
            return NSWindow.Level(rawValue: NSWindow.Level.modalPanel.rawValue - 1)
        case .glanceable:
            return NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 2)
        case .workspace:
            return .floating
        case .pinned:
            return .normal
        }
    }
}

extension NSWindow {
    /// Places the window at the level of `tier`. Changing the tier of a window that is already on screen takes effect at once and does not redraw it.
    @MainActor
    func applyTier(_ tier: BasilWindowTier) {
        level = tier.level
    }

    /// Pins the window to the desktop it is on, or lets it follow the person across every desktop again.
    ///
    /// A pinned window leaves "all desktops" and becomes a normal window of the desktop that is active, so going to another desktop leaves it behind, and it stacks like an ordinary window instead of floating. An unpinned window floats at the workspace level and appears on every desktop. Only the level and the desktop membership change, so the window is not redrawn, and the rest of its collection behavior is kept.
    @MainActor
    func applyDesktopPin(_ pinned: Bool) {
        var behavior = collectionBehavior
        if pinned {
            behavior.remove(.canJoinAllSpaces)
            behavior.insert(.managed)
        } else {
            behavior.remove(.managed)
            behavior.insert(.canJoinAllSpaces)
        }
        collectionBehavior = behavior
        applyTier(pinned ? .pinned : .workspace)
    }

    /// Applies the pin a page asked for in a bridge message shaped `{ pinned: Bool }`.
    ///
    /// Returns the pin state it applied, or nil, leaving the window as it was, when the message does not carry a real boolean.
    @MainActor
    @discardableResult
    func applyDesktopPin(fromBridgeMessage message: [String: Any]) -> Bool? {
        guard let pinned = message["pinned"] as? Bool else { return nil }
        applyDesktopPin(pinned)
        return pinned
    }

    /// Applies the property block shared by Basil's floating widget windows.
    ///
    /// The window is placed at the level of its tier (the workspace tier, `.floating`, unless the caller passes another), joins every space, ignores window cycling, does not hide on deactivate, and can be dragged by its background.
    ///
    /// - Parameters:
    ///   - title: Assigned only when non-nil.
    ///   - releasedWhenClosed: Assigned only when non-nil. Pass `nil` to keep the AppKit default, which some windows rely on.
    ///   - includesStationary: Adds `.stationary` to the collection behavior so the window does not move when switching spaces.
    ///   - ignoresWindowCycling: Adds `.ignoresCycle` so the window is skipped when cycling windows. Defaults to `true`.
    ///   - transparency: `.clearWithoutShadow` also clears the shadow, opacity, and background color.
    ///   - tier: The window's place in the stack of Basil windows. Defaults to `.workspace`.
    ///
    /// `delegate`, size limits, content view, appearance, and panel-only properties stay at the call site.
    @MainActor
    func configureFloatingWidget(
        title: String? = nil,
        releasedWhenClosed: Bool? = nil,
        includesStationary: Bool = false,
        ignoresWindowCycling: Bool = true,
        transparency: FloatingWidgetTransparency = .inherited,
        tier: BasilWindowTier = .workspace
    ) {
        if let title {
            self.title = title
        }
        if let releasedWhenClosed {
            isReleasedWhenClosed = releasedWhenClosed
        }
        applyTier(tier)
        var behavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        if ignoresWindowCycling {
            behavior.insert(.ignoresCycle)
        }
        if includesStationary {
            behavior.insert(.stationary)
        }
        collectionBehavior = behavior
        hidesOnDeactivate = false
        isMovableByWindowBackground = true
        if transparency == .clearWithoutShadow {
            hasShadow = false
            isOpaque = false
            backgroundColor = .clear
        }
        // Tells the window's pages when it goes out of sight and comes back, so the blueprint reveal replays on every appearance.
        BlueprintRevealVisibilityReporter.install(on: self)
    }
}
