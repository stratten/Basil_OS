import Foundation

/// Writes the audio pipeline's diagnostics to the helper's standard error, which the desktop host captures into its log.
final class DevLogger: @unchecked Sendable {
    static let shared = DevLogger()

    private let lock = NSLock()

    func debug(_ message: String, context: String? = nil) { write("DEBUG", message, context) }
    func info(_ message: String, context: String? = nil) { write("INFO", message, context) }
    func warning(_ message: String, context: String? = nil) { write("WARNING", message, context) }
    func error(_ message: String, context: String? = nil) { write("ERROR", message, context) }

    private func write(_ level: String, _ message: String, _ context: String?) {
        let line = context.map { "[\(level)] [\($0)] \(message)\n" } ?? "[\(level)] \(message)\n"
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardError.write(Data(line.utf8))
    }
}
