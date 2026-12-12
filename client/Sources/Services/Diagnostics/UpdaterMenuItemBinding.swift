import AppKit
import Sparkle

/// The wording of the "Check for Updates" menu item for each state Sparkle can be in.
///
/// Sparkle disables the item with no explanation while a check or download is running, so a person who clicks it a second time sees a grayed-out item and cannot tell whether anything is happening.
enum UpdaterMenuTitle {
    static let idle = "Check for Updates..."
    static let busy = "Checking for Updates..."

    static func title(canCheckForUpdates: Bool) -> String {
        canCheckForUpdates ? idle : busy
    }
}

/// Keeps the "Check for Updates" menu item's title in step with the updater, and logs each change so an update that seems stuck leaves a record of what Sparkle reported.
///
/// `canCheckForUpdates` and `sessionInProgress` are both KVO-compliant. One instance lives for the life of the app because the observations must outlive the menu-building code.
@MainActor
final class UpdaterMenuItemBinding {
    static let shared = UpdaterMenuItemBinding()

    private weak var menuItem: NSMenuItem?
    private var observations: [NSKeyValueObservation] = []

    private init() {}

    func attach(menuItem: NSMenuItem, updater: SPUUpdater) {
        observations.removeAll()
        self.menuItem = menuItem
        apply(canCheckForUpdates: updater.canCheckForUpdates, sessionInProgress: updater.sessionInProgress)

        observations.append(updater.observe(\.canCheckForUpdates, options: [.new]) { [weak self] updater, _ in
            let canCheck = updater.canCheckForUpdates
            let sessionInProgress = updater.sessionInProgress
            Task { @MainActor in
                self?.apply(canCheckForUpdates: canCheck, sessionInProgress: sessionInProgress)
            }
        })
        observations.append(updater.observe(\.sessionInProgress, options: [.new]) { [weak self] updater, _ in
            let canCheck = updater.canCheckForUpdates
            let sessionInProgress = updater.sessionInProgress
            Task { @MainActor in
                self?.apply(canCheckForUpdates: canCheck, sessionInProgress: sessionInProgress)
            }
        })
    }

    private func apply(canCheckForUpdates: Bool, sessionInProgress: Bool) {
        NSLog("ℹ️ BASIL: Updater state canCheckForUpdates=%@ sessionInProgress=%@", canCheckForUpdates ? "yes" : "no", sessionInProgress ? "yes" : "no")
        menuItem?.title = UpdaterMenuTitle.title(canCheckForUpdates: canCheckForUpdates)
    }
}
