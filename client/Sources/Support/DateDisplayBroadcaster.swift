import AppKit
import Combine
import WebKit

/// Pushes the user's date and time preferences into every web view in the app whenever they change.
///
/// A page that starts after the change already has the right values from the document-start script `BasilWebViewConfigurationFactory` installs. This covers the pages that are already open, with one mechanism instead of a bridge message per window: it finds each `WKWebView` in each app window and calls the page's `window.__basilApplyDateDisplay`.
@MainActor
final class DateDisplayBroadcaster {
    static let shared = DateDisplayBroadcaster()

    private var subscription: AnyCancellable?

    private init() {}

    /// Starts listening to the store. Calling it again does nothing.
    func start(store: DateDisplayPreferenceStore = .shared) {
        guard subscription == nil else { return }
        subscription = store.$preferences
            .dropFirst()
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] preferences in
                self?.push(preferences, to: NSApp.windows)
            }
    }

    /// Calls the page's apply function in every web view found in `windows`, and returns how many it reached.
    @discardableResult
    func push(_ preferences: DateDisplayPreferences, to windows: [NSWindow]) -> Int {
        let script = preferences.applyScriptSource
        var reached = 0
        for window in windows {
            for webView in Self.webViews(in: window.contentView) {
                webView.evaluateJavaScript(script, completionHandler: nil)
                reached += 1
            }
        }
        return reached
    }

    /// Every `WKWebView` at or below `root`, including ones nested inside other views (embedded panes).
    static func webViews(in root: NSView?) -> [WKWebView] {
        guard let root else { return [] }
        var found: [WKWebView] = []
        if let webView = root as? WKWebView { found.append(webView) }
        for subview in root.subviews {
            found.append(contentsOf: webViews(in: subview))
        }
        return found
    }
}
