import Foundation

/// The folder Basil keeps for one task chain's files, the one the backend gives its shell tool as its working folder. Files placed here are already inside what the agent may read and write, so a file the person drops onto a task lands where the agent can use it.
///
/// The backend owns this layout (`agent_task_workspaces/<chain id>` under its data directory, in `agent_task_workspace.py`). The name rule below repeats the backend's: anything outside letters, digits, underscore and hyphen becomes an underscore, and the name is cut to 128 characters.
enum AgentTaskWorkspaceDirectory {
    private static let maximumNameLength = 128
    private static let allowedScalars = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")

    /// The backend's data directory. `NSHomeDirectory()` ignores a process-level HOME override, so a validation run would otherwise reach into the real account's folder.
    static var defaultDataDirectory: URL {
        ProcessInfo.processInfo.environment["BASIL_DATA_DIR"]
            .flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true) }
            ?? BasilRuntimeProfile.localHomeURL.appendingPathComponent(".basil/data", isDirectory: true)
    }

    static func folderName(forChain chainKey: String) -> String {
        let trimmed = chainKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let sanitized = String(String.UnicodeScalarView(trimmed.unicodeScalars.map { allowedScalars.contains($0) ? $0 : "_" }))
        let cut = String(sanitized.prefix(maximumNameLength))
        return cut.isEmpty ? "unknown" : cut
    }

    /// The chain's workspace folder, made if it does not exist yet.
    @discardableResult
    static func ensureExists(forChain chainKey: String, dataDirectory: URL = defaultDataDirectory) throws -> URL {
        let directory = dataDirectory
            .appendingPathComponent("agent_task_workspaces", isDirectory: true)
            .appendingPathComponent(folderName(forChain: chainKey), isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }
}
