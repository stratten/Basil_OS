import AppKit
import Foundation

/// The opt-in that sends a copy of each run's logs to a known folder on the Desktop, in release builds as well as development builds.
///
/// It is off until the person turns it on in Settings, on the Home panel below Launch Preferences, so a release build never writes to a Desktop on its own. The backend reads the same preference, and a packaged backend also needs the environment flag from `backendEnvironment(base:enabled:)` because it ignores the preference otherwise.
enum DiagnosticLoggingPreference {
    /// The key the backend reads from the app's preferences, so it must not change.
    static let defaultsKey = "DesktopLoggingEnabled"
    static let backendEnvironmentKey = "BASIL_DESKTOP_DEBUG_LOGGING"
    static let folderName = "BasilDebugLogs"
    static let retentionDays = 14

    static func isEnabled(defaults: UserDefaults = BasilRuntimeProfile.userDefaults) -> Bool {
        defaults.bool(forKey: defaultsKey)
    }

    /// Shows the log folder in Finder, creating it first so the button works before the first log is written.
    @MainActor
    static func revealLogFolder(fileManager: FileManager = .default, workspace: NSWorkspace = .shared) {
        let folder = logFolderURL(fileManager: fileManager)
        try? fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        workspace.activateFileViewerSelecting([folder])
    }

    static func logFolderURL(fileManager: FileManager = .default) -> URL {
        let desktop = fileManager.urls(for: .desktopDirectory, in: .userDomainMask).first
            ?? fileManager.homeDirectoryForCurrentUser.appendingPathComponent("Desktop", isDirectory: true)
        return desktop.appendingPathComponent(folderName, isDirectory: true)
    }

    /// The environment the backend process starts with. The flag is added only when logging is on, and an inherited flag is removed when it is off, so turning logging off takes effect at the next launch.
    static func backendEnvironment(base: [String: String], enabled: Bool) -> [String: String] {
        var environment = base
        if enabled {
            environment[backendEnvironmentKey] = "1"
        } else {
            environment.removeValue(forKey: backendEnvironmentKey)
        }
        return environment
    }

    /// Deletes `Basil_` logs and samples older than the retention period and returns how many were removed. Nothing else in the folder is touched, which matches the backend's pruning.
    @discardableResult
    static func pruneOldLogs(
        in directory: URL,
        olderThanDays days: Int = retentionDays,
        now: Date = Date(),
        fileManager: FileManager = .default
    ) -> Int {
        let cutoff = now.addingTimeInterval(-Double(days) * 86_400)
        guard let entries = try? fileManager.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey],
            options: []
        ) else { return 0 }

        var removed = 0
        for entry in entries {
            let name = entry.lastPathComponent
            guard name.hasPrefix("Basil_"), name.hasSuffix(".log") || name.hasSuffix(".txt") else { continue }
            guard let values = try? entry.resourceValues(forKeys: [.contentModificationDateKey, .isRegularFileKey]),
                  values.isRegularFile == true,
                  let modified = values.contentModificationDate,
                  modified < cutoff else { continue }
            do {
                try fileManager.removeItem(at: entry)
                removed += 1
            } catch {
                continue
            }
        }
        return removed
    }
}
