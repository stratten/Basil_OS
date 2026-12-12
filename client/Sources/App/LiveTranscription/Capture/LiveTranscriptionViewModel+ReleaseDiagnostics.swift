import Foundation

extension LiveTranscriptionViewModel {
    /// Records a recording-start or recording-stop diagnostic where a release build can be investigated afterwards.
    ///
    /// The line goes to the system log under the `BASIL:` prefix (always on, readable with `log show`) and to the Diagnostic Logs folder when that setting is on, because several of the client's other log calls exist only in debug builds.
    nonisolated static func logReleaseDiagnostic(_ message: String) {
        NSLog("BASIL: \(message)")
        DevLogger.shared.warning(message, context: "LiveTranscriptionViewModel")
    }
}
