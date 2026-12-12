import Foundation
import XCTest
@testable import BasilClient

/// The folder names asserted here are the same ones `test_agent_task_workspace.py` asserts for the backend, so the two cannot drift apart without a test failing on one side.
final class AgentTaskWorkspaceDirectoryTests: XCTestCase {
    func testAnIdentifierMadeOfSafeCharactersIsKeptAsIs() {
        XCTAssertEqual(AgentTaskWorkspaceDirectory.folderName(forChain: "3f2a9c1e-7b4d-4e0a-9c55-0d1f8a6b2e47"), "3f2a9c1e-7b4d-4e0a-9c55-0d1f8a6b2e47")
        XCTAssertEqual(AgentTaskWorkspaceDirectory.folderName(forChain: "task_plain-id"), "task_plain-id")
    }

    func testUnsafeCharactersBecomeUnderscoresSoNothingEscapesTheWorkspaceRoot() {
        XCTAssertEqual(AgentTaskWorkspaceDirectory.folderName(forChain: "../weird id/with spaces"), "___weird_id_with_spaces")
    }

    func testSurroundingWhitespaceIsDroppedAndAnEmptyNameBecomesUnknown() {
        XCTAssertEqual(AgentTaskWorkspaceDirectory.folderName(forChain: "  chain-1\n"), "chain-1")
        XCTAssertEqual(AgentTaskWorkspaceDirectory.folderName(forChain: "   "), "unknown")
        XCTAssertEqual(AgentTaskWorkspaceDirectory.folderName(forChain: ""), "unknown")
    }

    func testALongNameIsCutToOneHundredTwentyEightCharacters() {
        let name = AgentTaskWorkspaceDirectory.folderName(forChain: String(repeating: "a", count: 300))
        XCTAssertEqual(name.count, 128)
    }

    func testTheWorkspaceFolderIsMadeUnderTheDataDirectoryAndReused() throws {
        let dataDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("workspace-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dataDirectory) }

        let first = try AgentTaskWorkspaceDirectory.ensureExists(forChain: "chain-1", dataDirectory: dataDirectory)
        try Data("kept".utf8).write(to: first.appendingPathComponent("note.txt"))
        let second = try AgentTaskWorkspaceDirectory.ensureExists(forChain: "chain-1", dataDirectory: dataDirectory)

        XCTAssertEqual(first, second)
        XCTAssertEqual(first.deletingLastPathComponent().lastPathComponent, "agent_task_workspaces")
        XCTAssertEqual(first.lastPathComponent, "chain-1")
        XCTAssertTrue(FileManager.default.fileExists(atPath: second.appendingPathComponent("note.txt").path), "A second call must not clear what the first one kept.")
    }
}
