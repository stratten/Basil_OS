import XCTest
@testable import BasilClient

@MainActor
final class BackendLaunchScriptTests: XCTestCase {
    func testTheExitStatusAndBothStreamsAreReturned() async {
        let result = await BackendLaunchScript.run(command: "echo to-out; echo to-err >&2; exit 3", environment: ["PATH": "/usr/bin:/bin"])

        XCTAssertEqual(result.status, 3)
        XCTAssertFalse(result.succeeded)
        XCTAssertEqual(result.output, "to-out\n")
        XCTAssertEqual(result.errorOutput, "to-err\n")
    }

    func testAScriptThatWritesFarMoreThanAPipeHoldsToStandardErrorStillFinishes() async {
        // The real script traces every command to standard error for as long as it waits. An unread pipe holds 64 KB, so this would hang if only standard output were read first.
        let command = "for i in $(seq 1 3000); do echo \"trace line $i padded padded padded padded padded padded\" >&2; done; echo done"

        let result = await BackendLaunchScript.run(command: command, environment: ["PATH": "/usr/bin:/bin"])

        XCTAssertTrue(result.succeeded)
        XCTAssertEqual(result.output, "done\n")
        XCTAssertLessThanOrEqual(result.errorOutput.utf8.count, BackendLaunchScript.OutputBuffer.limitBytes)
        XCTAssertTrue(result.errorOutput.contains("trace line 3000"), "The end of the output is kept, because that is where a failure is")
    }

    func testTheMainThreadIsNotBlockedWhileTheScriptRuns() async {
        var ticks = 0
        let ticker = Task { @MainActor in
            while !Task.isCancelled {
                ticks += 1
                try? await Task.sleep(nanoseconds: 20_000_000)
            }
        }

        _ = await BackendLaunchScript.run(command: "sleep 0.6", environment: ["PATH": "/usr/bin:/bin"])
        ticker.cancel()

        XCTAssertGreaterThan(ticks, 5, "The main actor kept running while the script waited")
    }

    func testAScriptRunWithAnEmptyEnvironmentStillReportsItsStatus() {
        let result = BackendLaunchScript.runSynchronously(command: "exit 0", environment: [:])

        XCTAssertEqual(result.status, 0)
        XCTAssertNil(result.runError)
    }

    func testTheFailureReasonIsTheLastOneTheScriptWrote() {
        let log = """
        2026-12-08 06:14:09 - [BACKEND] ❌ Backend failed to start on port 8000 after 12s.
        2026-12-08 06:14:09 - [BACKEND] ❌ Error: Backend failed to start: the backend reported a failure during 'Opening the database': disk is full
        2026-12-08 06:14:10 - [BACKEND] 📝 Full log: /tmp/backend.log
        2026-12-08 06:15:00 - [BACKEND] ❌ Error: Backend failed to start: the backend process (PID: 99) exited after 3s
        """

        XCTAssertEqual(BackendLaunchScript.failureReason(in: log), "the backend process (PID: 99) exited after 3s")
        XCTAssertNil(BackendLaunchScript.failureReason(in: "2026-12-08 06:14:09 - [BACKEND] Starting Basil backend..."))
        XCTAssertNil(BackendLaunchScript.failureReason(in: ""))
    }

    func testOnlyWhatTheLogGainedAfterTheOffsetCounts() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("backend-\(UUID().uuidString).log")
        defer { try? FileManager.default.removeItem(at: url) }
        try "old - Backend failed to start: an earlier failure\n".write(to: url, atomically: true, encoding: .utf8)
        let offset = BackendLaunchScript.logSize(at: url)

        XCTAssertNil(BackendLaunchScript.failureReason(inLogAt: url, after: offset), "An earlier launch's reason is not this launch's")

        let handle = try FileHandle(forWritingTo: url)
        try handle.seekToEnd()
        handle.write(Data("new - Backend failed to start: this launch failed\n".utf8))
        try handle.close()

        XCTAssertEqual(BackendLaunchScript.failureReason(inLogAt: url, after: offset), "this launch failed")
        XCTAssertNil(BackendLaunchScript.failureReason(inLogAt: url.appendingPathExtension("missing"), after: 0))
    }

    func testAFailureIsFoundInThePerRunFileTheLinkNowLeadsTo() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("backend-link-\(UUID().uuidString)", isDirectory: true)
        let runs = folder.appendingPathComponent("backend", isDirectory: true)
        try FileManager.default.createDirectory(at: runs, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let link = folder.appendingPathComponent("backend.log")

        // The previous launch left a long log, so a size recorded from it is larger than the next launch's whole file.
        let previous = runs.appendingPathComponent("backend_20261210_110000.log")
        try String(repeating: "an earlier launch line that is long enough to matter\n", count: 200).write(to: previous, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: "backend/backend_20261210_110000.log")
        let sizeBefore = BackendLaunchScript.logSize(at: link)
        let targetBefore = link.resolvingSymlinksInPath()

        let current = runs.appendingPathComponent("backend_20261210_120000.log")
        try "start\nBackend failed to start: the database is locked\n".write(to: current, atomically: true, encoding: .utf8)
        try FileManager.default.removeItem(at: link)
        try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: "backend/backend_20261210_120000.log")

        let offset = BackendLaunchScript.launchLogOffset(previousTarget: targetBefore, previousSize: sizeBefore, current: link)
        XCTAssertEqual(offset, 0, "A different file belongs to this launch from its first byte")
        XCTAssertEqual(BackendLaunchScript.failureReason(inLogAt: link, after: offset), "the database is locked")
        XCTAssertNil(BackendLaunchScript.failureReason(inLogAt: link, after: sizeBefore), "The old offset would have lost the reason")
    }

    func testTheSameFileKeepsItsOffsetAndAFirstLaunchStartsAtTheBeginning() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("backend-same-\(UUID().uuidString).log")
        defer { try? FileManager.default.removeItem(at: url) }
        try "old line\n".write(to: url, atomically: true, encoding: .utf8)
        let target = url.resolvingSymlinksInPath()

        XCTAssertEqual(BackendLaunchScript.launchLogOffset(previousTarget: target, previousSize: 9, current: url), 9)
        XCTAssertEqual(BackendLaunchScript.launchLogOffset(previousTarget: nil, previousSize: 0, current: url), 0)
        XCTAssertEqual(
            BackendLaunchScript.launchLogOffset(previousTarget: target.deletingLastPathComponent().appendingPathComponent("other.log"), previousSize: 9, current: url),
            0
        )
    }
}
