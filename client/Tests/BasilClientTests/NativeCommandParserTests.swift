import XCTest
@testable import BasilClient

final class NativeCommandParserTests: XCTestCase {
    func testOpenSettingsWithoutATabIsAccepted() {
        XCTAssertEqual(NativeCommandParser.parse(["verb": "open_settings", "params": [:]]), .success(.openSettings(tab: nil)))
        XCTAssertEqual(NativeCommandParser.parse(["verb": "open_settings"]), .success(.openSettings(tab: nil)))
    }

    func testOpenSettingsWithAListedTabIsAccepted() {
        XCTAssertEqual(NativeCommandParser.parse(["verb": "open_settings", "params": ["tab": "appearance"]]), .success(.openSettings(tab: "appearance")))
    }

    func testEveryListedTabIsAccepted() {
        for tab in NativeCommandParser.settingsTabs {
            XCTAssertEqual(NativeCommandParser.parse(["verb": "open_settings", "params": ["tab": tab]]), .success(.openSettings(tab: tab)))
        }
    }

    func testAnUnlistedTabIsRefused() {
        for tab in ["", "../secrets", "Appearance", "unknown"] {
            guard case .failure = NativeCommandParser.parse(["verb": "open_settings", "params": ["tab": tab]]) else {
                return XCTFail("\(tab) should be refused")
            }
        }
    }

    func testANonStringTabAndExtraParametersAreRefused() {
        guard case .failure = NativeCommandParser.parse(["verb": "open_settings", "params": ["tab": 5]]) else { return XCTFail("a number is not a tab") }
        guard case .failure = NativeCommandParser.parse(["verb": "open_settings", "params": ["tab": "models", "url": "https://example.com"]]) else { return XCTFail("extra parameters are refused") }
    }

    func testAnUnknownOrMissingVerbIsRefused() {
        guard case .failure = NativeCommandParser.parse(["verb": "quit"]) else { return XCTFail("quit is not a verb") }
        guard case .failure = NativeCommandParser.parse(["params": [:]]) else { return XCTFail("a verb is required") }
    }

    func testOpenTaskWithASafeIdIsAccepted() {
        XCTAssertEqual(NativeCommandParser.parse(["verb": "open_task", "params": ["task_id": "3f2a9c1e-7b64-4d0a-9d55-0c1b2a3d4e5f"]]), .success(.openTask(taskId: "3f2a9c1e-7b64-4d0a-9d55-0c1b2a3d4e5f")))
        XCTAssertEqual(NativeCommandParser.parse(["verb": "open_task", "params": ["task_id": "t_1"]]), .success(.openTask(taskId: "t_1")))
    }

    func testOpenTaskRefusesAMissingEmptyUnsafeOrOverlongId() {
        let tooLong = String(repeating: "a", count: 81)
        for params in [[:], ["task_id": ""], ["task_id": "../etc/passwd"], ["task_id": "-leading"], ["task_id": "has space"], ["task_id": "a;b"], ["task_id": tooLong], ["task_id": 7]] as [[String: Any]] {
            guard case .failure = NativeCommandParser.parse(["verb": "open_task", "params": params]) else {
                return XCTFail("\(params) should be refused")
            }
        }
    }

    func testOpenTaskRefusesExtraParameters() {
        guard case .failure = NativeCommandParser.parse(["verb": "open_task", "params": ["task_id": "t1", "url": "https://example.com"]]) else {
            return XCTFail("extra parameters are refused")
        }
    }
}
