import Foundation

/// Runs `build/scripts/start_backend.sh` for a full build, and reads why it failed.
///
/// The script does not return until the backend answers `/health` or has failed, and a backend migrating a large database can take minutes to get there. Two things follow. The script runs away from the main thread, so the window and the menu bar keep working while it waits. And both of its output pipes are read while it runs, because the script traces every command to standard error and a pipe nobody reads fills up after 64 KB, which would freeze the script and with it the backend start.
enum BackendLaunchScript {
    struct RunResult: Sendable {
        /// The script's exit status, or nil when it could not be run at all.
        let status: Int32?
        let runError: String?
        let output: String
        let errorOutput: String

        var succeeded: Bool { status == 0 }
    }

    /// Keeps only the end of what a process wrote, since the end is where its failure is, and a long wait would otherwise grow without bound.
    final class OutputBuffer: @unchecked Sendable {
        static let limitBytes = 64 * 1024
        private let lock = NSLock()
        private var data = Data()

        func append(_ chunk: Data) {
            lock.lock()
            defer { lock.unlock() }
            data.append(chunk)
            if data.count > Self.limitBytes {
                data.removeFirst(data.count - Self.limitBytes)
            }
        }

        var text: String {
            lock.lock()
            defer { lock.unlock() }
            return String(decoding: data, as: UTF8.self)
        }
    }

    static func run(command: String, environment: [String: String]) async -> RunResult {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: runSynchronously(command: command, environment: environment))
            }
        }
    }

    static func runSynchronously(command: String, environment: [String: String]) -> RunResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = ["-c", command]
        process.environment = environment

        let outputPipe = Pipe()
        let errorPipe = Pipe()
        process.standardOutput = outputPipe
        process.standardError = errorPipe

        do {
            try process.run()
        } catch {
            return RunResult(status: nil, runError: error.localizedDescription, output: "", errorOutput: "")
        }

        let output = OutputBuffer()
        let errorOutput = OutputBuffer()
        let drained = DispatchGroup()
        for (pipe, buffer) in [(outputPipe, output), (errorPipe, errorOutput)] {
            drained.enter()
            DispatchQueue.global(qos: .utility).async {
                // `availableData` is empty only at end of file, once the script and everything it started with this pipe have closed it.
                while true {
                    let chunk = pipe.fileHandleForReading.availableData
                    if chunk.isEmpty { break }
                    buffer.append(chunk)
                }
                drained.leave()
            }
        }
        process.waitUntilExit()
        drained.wait()
        return RunResult(status: process.terminationStatus, runError: nil, output: output.text, errorOutput: errorOutput.text)
    }

    private static let failureMarker = "Backend failed to start: "

    /// The size of the backend log now, so a later read looks only at what this launch wrote and never at the reason an earlier launch failed.
    static func logSize(at url: URL) -> UInt64 {
        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
        return (attributes?[.size] as? NSNumber)?.uint64Value ?? 0
    }

    /// Where to start reading the backend log for the launch that just ran. Each launch writes its own file and `backend.log` is a link to the newest one, so when the link leads to a different file than it did before the launch, that whole file belongs to this launch and reading starts at its beginning. When it is still the same file, which is an older build's single log, only what it gained since `previousSize` belongs to this launch.
    static func launchLogOffset(previousTarget: URL?, previousSize: UInt64, current url: URL) -> UInt64 {
        guard let previousTarget else { return previousSize }
        return url.resolvingSymlinksInPath() == previousTarget ? previousSize : 0
    }

    /// The reason the launch script gave for failing, taken from the backend log after `offset`, or nil when it gave none. The script writes it as "Backend failed to start: <reason>".
    static func failureReason(inLogAt url: URL, after offset: UInt64) -> String? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        let size = logSize(at: url)
        let start = max(offset, size > UInt64(OutputBuffer.limitBytes) ? size - UInt64(OutputBuffer.limitBytes) : 0)
        guard start < size else { return nil }
        do {
            try handle.seek(toOffset: start)
            let text = String(decoding: handle.readDataToEndOfFile(), as: UTF8.self)
            return failureReason(in: text)
        } catch {
            return nil
        }
    }

    static func failureReason(in text: String) -> String? {
        for line in text.split(separator: "\n").reversed() {
            guard let range = line.range(of: failureMarker) else { continue }
            let reason = line[range.upperBound...].trimmingCharacters(in: .whitespaces)
            if !reason.isEmpty { return reason }
        }
        return nil
    }
}
