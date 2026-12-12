import XCTest
@testable import BasilClient

final class DiagnosticLoggingPreferenceTests: XCTestCase {
    private func makeDefaults() -> UserDefaults {
        let suite = "DiagnosticLoggingPreferenceTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        return defaults
    }

    func testLoggingIsOffUntilThePersonTurnsItOn() {
        let defaults = makeDefaults()

        XCTAssertFalse(DiagnosticLoggingPreference.isEnabled(defaults: defaults))

        defaults.set(true, forKey: DiagnosticLoggingPreference.defaultsKey)
        XCTAssertTrue(DiagnosticLoggingPreference.isEnabled(defaults: defaults))
    }

    func testThePreferenceKeyMatchesWhatTheBackendReads() {
        XCTAssertEqual(DiagnosticLoggingPreference.defaultsKey, "DesktopLoggingEnabled")
    }

    func testBackendGetsTheFlagOnlyWhenLoggingIsOn() {
        let on = DiagnosticLoggingPreference.backendEnvironment(base: ["PATH": "/usr/bin"], enabled: true)
        XCTAssertEqual(on["BASIL_DESKTOP_DEBUG_LOGGING"], "1")
        XCTAssertEqual(on["PATH"], "/usr/bin")

        let off = DiagnosticLoggingPreference.backendEnvironment(base: ["PATH": "/usr/bin"], enabled: false)
        XCTAssertNil(off["BASIL_DESKTOP_DEBUG_LOGGING"])
    }

    func testTurningLoggingOffRemovesAFlagInheritedFromTheParentEnvironment() {
        let off = DiagnosticLoggingPreference.backendEnvironment(base: ["BASIL_DESKTOP_DEBUG_LOGGING": "1"], enabled: false)

        XCTAssertNil(off["BASIL_DESKTOP_DEBUG_LOGGING"])
    }

    func testLogFolderIsBasilDebugLogsOnTheDesktop() {
        let folder = DiagnosticLoggingPreference.logFolderURL()

        XCTAssertEqual(folder.lastPathComponent, "BasilDebugLogs")
        XCTAssertEqual(folder.deletingLastPathComponent().lastPathComponent, "Desktop")
    }

    func testPruneRemovesOnlyOldBasilLogsAndSamples() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let now = Date()

        func make(_ name: String, ageDays: Double) throws -> URL {
            let url = directory.appendingPathComponent(name)
            try "x".write(to: url, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.modificationDate: now.addingTimeInterval(-ageDays * 86_400)], ofItemAtPath: url.path)
            return url
        }

        let oldClient = try make("Basil_20260409_101010_AAAAAAAA.log", ageDays: 200)
        let oldSample = try make("Basil_MainStall_20260409_101010.sample.txt", ageDays: 30)
        let recent = try make("Basil_20261129_101010_CCCCCCCC.log", ageDays: 2)
        let unrelated = try make("notes.txt", ageDays: 400)
        let otherExtension = try make("Basil_export.csv", ageDays: 400)

        let removed = DiagnosticLoggingPreference.pruneOldLogs(in: directory, now: now)

        XCTAssertEqual(removed, 2)
        XCTAssertFalse(FileManager.default.fileExists(atPath: oldClient.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: oldSample.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: recent.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: unrelated.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: otherExtension.path))
    }

    func testPruneOfAMissingFolderRemovesNothing() {
        let missing = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)

        XCTAssertEqual(DiagnosticLoggingPreference.pruneOldLogs(in: missing), 0)
    }
}
