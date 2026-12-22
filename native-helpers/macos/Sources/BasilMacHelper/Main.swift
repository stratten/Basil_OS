import Foundation
import BasilMacHelperCore

final class StdoutLineWriter: @unchecked Sendable {
    private let lock = NSLock()

    func writeLine(_ line: String) {
        lock.lock()
        defer { lock.unlock() }
        print(line)
        fflush(stdout)
    }
}

func parseParentPid(args: [String]) -> pid_t? {
    guard let idx = args.firstIndex(of: "--parent-pid"), idx + 1 < args.count else {
        return nil
    }
    return pid_t(args[idx + 1])
}

let stdoutWriter = StdoutLineWriter()
let router = MacHelperRpcRouter(
    useSystemKeychain: true,
    enableLiveHardware: true,
    onNotification: { line in
        stdoutWriter.writeLine(line)
    }
)
var parentWatchdog: DispatchSourceProcess?

if let parentPid = parseParentPid(args: CommandLine.arguments), parentPid > 1 {
    let source = DispatchSource.makeProcessSource(identifier: parentPid, eventMask: .exit, queue: .global(qos: .utility))
    source.setEventHandler {
        exit(0)
    }
    source.resume()
    parentWatchdog = source
}

while let line = readLine(strippingNewline: true) {
    if let response = router.handleLine(line) {
        stdoutWriter.writeLine(response)
    }
}

_ = parentWatchdog
