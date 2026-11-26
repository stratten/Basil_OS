import Darwin
import Foundation

/// How the development build of the app restarts a backend that has stopped answering.
///
/// `./dev.sh` runs the backend itself and starts the app with `--no-backend-startup`, so the app never owns that backend and, until now, never watched it. A full build owns its backend and restarts it through ``AppDelegate/startBackendProcess()``. To make the development app behave the same way, `./dev.sh` passes the app the path of `scripts/dev-backend.sh`, the script that also made the first start, in `BASIL_DEV_BACKEND_SCRIPT`, together with its own pid in `BASIL_DEV_SUPERVISOR_PID`. When the monitor decides the backend needs a restart, this runs that script's `restart` command.
///
/// The supervisor pid matters because quitting `./dev.sh` with Ctrl+C stops the backend but leaves the app running. Without that check the monitor would start a new backend that nothing tracks and nothing stops.
enum DevelopmentBackendRestart {
    static let scriptEnvironmentKey = "BASIL_DEV_BACKEND_SCRIPT"
    static let supervisorPidEnvironmentKey = "BASIL_DEV_SUPERVISOR_PID"

    /// The restart script's absolute path when this app was started by `./dev.sh`, and nil in every other launch, including a full build. The value must be an absolute path to an executable file, so a stray or stale variable never turns into a command.
    static func scriptPath(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        isExecutableFile: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) }
    ) -> String? {
        guard let value = environment[scriptEnvironmentKey]?.trimmingCharacters(in: .whitespacesAndNewlines),
              value.hasPrefix("/"),
              isExecutableFile(value) else {
            return nil
        }
        return value
    }

    /// Whether the `./dev.sh` that started this app is still running. A missing or unreadable pid counts as not running, because the script is only worth running while something is there to clean up after it.
    static func supervisorIsRunning(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        processExists: (pid_t) -> Bool = { kill($0, 0) == 0 || errno == EPERM }
    ) -> Bool {
        guard let text = environment[supervisorPidEnvironmentKey]?.trimmingCharacters(in: .whitespacesAndNewlines),
              let pid = pid_t(text), pid > 1 else {
            return false
        }
        return processExists(pid)
    }

    /// Runs `<script> restart` away from the main thread and returns whether it reported success, which means the new backend answered `/health`. The script stops the old backend by pid file and by port, and kills it if it ignores a polite stop, so a frozen backend does not block the restart.
    static func restart(scriptPath: String) async -> Bool {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: runRestartScript(at: scriptPath))
            }
        }
    }

    private static func runRestartScript(at scriptPath: String) -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: scriptPath)
        process.arguments = ["restart"]
        let outputPipe = Pipe()
        process.standardOutput = outputPipe
        process.standardError = outputPipe
        do {
            try process.run()
        } catch {
            NSLog("❌ BASIL: Could not run the development backend restart script %@: %@", scriptPath, error.localizedDescription)
            return false
        }
        // The script sends the backend's own output to the backend log, so this pipe closes when the script exits.
        let output = outputPipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        if let text = String(data: output, encoding: .utf8), !text.isEmpty {
            NSLog("📜 BASIL development backend restart: %@", text)
        }
        NSLog("🏁 BASIL: Development backend restart script exited with status %d", process.terminationStatus)
        return process.terminationStatus == 0
    }
}
