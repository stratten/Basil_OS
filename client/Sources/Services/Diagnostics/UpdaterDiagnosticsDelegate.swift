import Foundation
import Sparkle

/// Records each step of an in-app update in the system log, so a download that stalls or an installer that will not start leaves something to read afterward.
///
/// Sparkle runs the whole update inside this app, downloading the new version from the update feed and handing it to its own installer, and it keeps only a weak reference to its delegate. Before this existed the updater had no delegate, so a failed update showed the person an error and left Basil with no record of how far it got. Every line starts with "BASIL: Updater" so it can be found with `log show --predicate 'eventMessage CONTAINS "BASIL: Updater"'`. Download progress is not logged line by line; the lines say when a download started, finished or failed, which is what tells a stalled download apart from a corrupt one.
final class UpdaterDiagnosticsDelegate: NSObject, SPUUpdaterDelegate {
    /// One instance for the life of the app, because Sparkle does not retain its delegate.
    static let shared = UpdaterDiagnosticsDelegate()

    private override init() {
        super.init()
    }

    // MARK: - Checking

    func updater(_ updater: SPUUpdater, didFinishLoading appcast: SUAppcast) {
        NSLog("ℹ️ BASIL: Updater loaded the update feed (%ld items) from %@", appcast.items.count, Self.describe(updater.feedURL))
    }

    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        NSLog("ℹ️ BASIL: Updater found %@", Self.describe(item))
    }

    func updaterDidNotFindUpdate(_ updater: SPUUpdater, error: any Error) {
        NSLog("ℹ️ BASIL: Updater found no newer version (%@)", Self.describe(error))
    }

    // MARK: - Download and install

    func updater(_ updater: SPUUpdater, willDownloadUpdate item: SUAppcastItem, with request: NSMutableURLRequest) {
        NSLog("⬇️ BASIL: Updater started downloading %@", Self.describe(item))
    }

    func updater(_ updater: SPUUpdater, didDownloadUpdate item: SUAppcastItem) {
        NSLog("✅ BASIL: Updater finished downloading %@", Self.describe(item))
    }

    func updater(_ updater: SPUUpdater, failedToDownloadUpdate item: SUAppcastItem, error: any Error) {
        NSLog("❌ BASIL: Updater failed to download %@: %@", Self.describe(item), Self.describe(error))
    }

    func updater(_ updater: SPUUpdater, willExtractUpdate item: SUAppcastItem) {
        NSLog("ℹ️ BASIL: Updater is unpacking %@", Self.describe(item))
    }

    func updater(_ updater: SPUUpdater, didExtractUpdate item: SUAppcastItem) {
        NSLog("✅ BASIL: Updater unpacked %@", Self.describe(item))
    }

    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
        NSLog("ℹ️ BASIL: Updater is about to install %@", Self.describe(item))
    }

    func updaterWillRelaunchApplication(_ updater: SPUUpdater) {
        NSLog("ℹ️ BASIL: Updater is relaunching Basil to finish the update")
    }

    // MARK: - Failure

    func updater(_ updater: SPUUpdater, didAbortWithError error: any Error) {
        NSLog("❌ BASIL: Updater stopped with an error: %@", Self.describe(error))
    }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: (any Error)?) {
        if let error {
            NSLog("⚠️ BASIL: Updater finished a check (kind %ld) with an error: %@", updateCheck.rawValue, Self.describe(error))
        } else {
            NSLog("ℹ️ BASIL: Updater finished a check (kind %ld) without an error", updateCheck.rawValue)
        }
    }

    // MARK: - Formatting

    private static func describe(_ item: SUAppcastItem) -> String {
        let version = item.displayVersionString.isEmpty ? item.versionString : item.displayVersionString
        let megabytes = item.contentLength > 0 ? String(format: "%.0f MB", Double(item.contentLength) / 1_048_576) : "size unknown"
        return "version \(version) (\(megabytes)) from \(describe(item.fileURL))"
    }

    private static func describe(_ url: URL?) -> String {
        url?.absoluteString ?? "an unknown address"
    }

    /// The error's domain, code and message, plus the underlying error when there is one, because Sparkle usually wraps the real cause.
    private static func describe(_ error: any Error) -> String {
        let nsError = error as NSError
        var text = "\(nsError.domain) \(nsError.code): \(nsError.localizedDescription)"
        if let reason = nsError.localizedFailureReason, !reason.isEmpty {
            text += " (\(reason))"
        }
        if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? NSError {
            text += " [underlying \(underlying.domain) \(underlying.code): \(underlying.localizedDescription)]"
        }
        return text
    }
}
