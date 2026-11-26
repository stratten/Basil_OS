import XCTest
@testable import BasilClient

final class DevelopmentBackendRestartTests: XCTestCase {
    private let key = DevelopmentBackendRestart.scriptEnvironmentKey
    private let pidKey = DevelopmentBackendRestart.supervisorPidEnvironmentKey

    func testScriptPathIsNilWhenTheVariableIsAbsent() {
        XCTAssertNil(DevelopmentBackendRestart.scriptPath(environment: [:], isExecutableFile: { _ in true }))
    }

    func testScriptPathIsNilForARelativeOrEmptyValue() {
        for value in ["", "   ", "scripts/dev-backend.sh", "./dev-backend.sh"] {
            XCTAssertNil(
                DevelopmentBackendRestart.scriptPath(environment: [key: value], isExecutableFile: { _ in true }),
                "\(value) must not be accepted"
            )
        }
    }

    func testScriptPathIsNilWhenTheFileIsNotExecutable() {
        XCTAssertNil(DevelopmentBackendRestart.scriptPath(environment: [key: "/tmp/dev-backend.sh"], isExecutableFile: { _ in false }))
    }

    func testScriptPathReturnsAnExecutableAbsolutePathWithWhitespaceTrimmed() {
        let path = DevelopmentBackendRestart.scriptPath(
            environment: [key: "  /tmp/dev-backend.sh\n"],
            isExecutableFile: { $0 == "/tmp/dev-backend.sh" }
        )
        XCTAssertEqual(path, "/tmp/dev-backend.sh")
    }

    func testSupervisorIsNotRunningWithoutAUsablePid() {
        for environment in [[String: String](), [pidKey: ""], [pidKey: "abc"], [pidKey: "0"], [pidKey: "1"], [pidKey: "-5"]] {
            XCTAssertFalse(
                DevelopmentBackendRestart.supervisorIsRunning(environment: environment, processExists: { _ in true }),
                "\(environment) must not count as a running supervisor"
            )
        }
    }

    func testSupervisorIsRunningOnlyWhenItsProcessExists() {
        XCTAssertTrue(DevelopmentBackendRestart.supervisorIsRunning(environment: [pidKey: "4242"], processExists: { $0 == 4242 }))
        XCTAssertFalse(DevelopmentBackendRestart.supervisorIsRunning(environment: [pidKey: "4242"], processExists: { _ in false }))
    }

    func testSupervisorCheckSeesTheRealCurrentProcess() {
        let ownPid = String(ProcessInfo.processInfo.processIdentifier)
        XCTAssertTrue(DevelopmentBackendRestart.supervisorIsRunning(environment: [pidKey: ownPid]))
    }

    func testRestartReportsSuccessAndFailureFromTheScriptExitStatus() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("dev-restart-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        func makeScript(named name: String, exitStatus: Int) throws -> String {
            let url = directory.appendingPathComponent(name)
            try "#!/bin/bash\n[ \"$1\" = restart ] || exit 64\necho restarting\nexit \(exitStatus)\n".write(to: url, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
            return url.path
        }

        let succeeds = try makeScript(named: "ok.sh", exitStatus: 0)
        let fails = try makeScript(named: "fail.sh", exitStatus: 1)
        let restartOK = await DevelopmentBackendRestart.restart(scriptPath: succeeds)
        let restartFailed = await DevelopmentBackendRestart.restart(scriptPath: fails)
        let restartMissing = await DevelopmentBackendRestart.restart(scriptPath: directory.appendingPathComponent("missing.sh").path)
        XCTAssertTrue(restartOK)
        XCTAssertFalse(restartFailed)
        XCTAssertFalse(restartMissing)
    }
}
