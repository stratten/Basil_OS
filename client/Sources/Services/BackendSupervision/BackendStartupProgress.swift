import Foundation

/// What the backend says it is doing while it starts.
///
/// The backend cannot answer a request until every startup step is finished, so the client cannot tell a backend that is busy migrating a large database from one that is hung by asking it. The backend writes this record to `~/.basil/runtime/startup_progress.txt` instead (see `backend/src/api/core/runtime/startup_progress.py`): the step it is in, when the step began, and a heartbeat it refreshes every second. The splash window shows the step, and treats a record that is not being refreshed as a hung backend.
struct BackendStartupProgress: Equatable {
    enum State: String {
        case starting
        case ready
        case failed
    }

    /// A backend whose heartbeat is older than this is hung, not slow.
    static let stallSeconds: TimeInterval = 60
    /// Clock readings of the same launch can differ by a moment, so a record that began this much before the launch still counts as the launch's.
    static let launchSlackSeconds: TimeInterval = 2

    let state: State
    let phase: String
    let detail: String
    let pid: Int
    let startedAt: Date
    let phaseStartedAt: Date
    let updatedAt: Date

    static func defaultFileURL(homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        homeDirectory.appendingPathComponent(".basil", isDirectory: true)
            .appendingPathComponent("runtime", isDirectory: true)
            .appendingPathComponent("startup_progress.txt")
    }

    /// Reads the record at `url`, or returns nil when the file is missing or is not a valid record. A backend that has not written it yet is the normal case early in a launch, so nil is not an error.
    static func read(at url: URL = defaultFileURL()) -> BackendStartupProgress? {
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return parse(text)
    }

    static func parse(_ text: String) -> BackendStartupProgress? {
        var fields: [String: String] = [:]
        for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
            guard let separator = line.firstIndex(of: "=") else { continue }
            let key = String(line[line.startIndex..<separator])
            let value = String(line[line.index(after: separator)...])
            fields[key] = value
        }
        guard let stateText = fields["state"], let state = State(rawValue: stateText),
              let startedAt = fields["started_at"].flatMap(Double.init),
              let updatedAt = fields["updated_at"].flatMap(Double.init) else {
            return nil
        }
        let phaseStartedAt = fields["phase_started_at"].flatMap(Double.init) ?? startedAt
        return BackendStartupProgress(
            state: state,
            phase: fields["phase"] ?? "",
            detail: fields["detail"] ?? "",
            pid: fields["pid"].flatMap(Int.init) ?? 0,
            startedAt: Date(timeIntervalSince1970: startedAt),
            phaseStartedAt: Date(timeIntervalSince1970: phaseStartedAt),
            updatedAt: Date(timeIntervalSince1970: updatedAt)
        )
    }

    /// Whether this record was written by a backend started for the launch that began at `launch`, and not left over from an earlier run.
    func belongsToLaunch(startedAfter launch: Date) -> Bool {
        startedAt >= launch.addingTimeInterval(-Self.launchSlackSeconds)
    }

    func heartbeatAge(now: Date) -> TimeInterval {
        now.timeIntervalSince(updatedAt)
    }

    var startingMessage: String {
        phase.isEmpty ? "Starting Basil..." : "Starting Basil. \(phase)"
    }

    var failureReason: String {
        let step = phase.isEmpty ? "startup" : "'\(phase)'"
        return detail.isEmpty
            ? "the backend reported a failure during \(step)"
            : "the backend reported a failure during \(step): \(detail)"
    }

    var stalledReason: String {
        let step = phase.isEmpty ? "startup" : "'\(phase)'"
        return "the backend stopped responding during \(step)"
    }

    static func failureMessage(reason: String) -> String {
        "Basil could not start its backend: \(reason). You can close this window."
    }
}
