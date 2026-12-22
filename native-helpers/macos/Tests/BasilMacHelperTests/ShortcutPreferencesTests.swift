import Foundation
import XCTest
@testable import BasilMacHelperCore

final class ShortcutPreferencesTests: XCTestCase {
    func testPropertyListValuesBecomeJsonValuesWithBooleansKept() throws {
        let value: [String: Any] = [
            "enabled": NSNumber(value: true),
            "value": ["type": "standard", "parameters": [NSNumber(value: 32), NSNumber(value: 49), NSNumber(value: 1_048_576)]],
            "stamp": Date(),
        ]
        let safe = ShortcutPreferences.jsonSafe(value) as? [String: Any]
        XCTAssertEqual(safe?["enabled"] as? Bool, true)
        XCTAssertTrue(safe?["stamp"] is NSNull)
        let data = try JSONSerialization.data(withJSONObject: safe ?? [:])
        let decoded = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        XCTAssertEqual(((decoded?["value"] as? [String: Any])?["parameters"] as? [Int]), [32, 49, 1_048_576])
    }

    func testCurrentStateIsSerializable() throws {
        let state = ShortcutPreferences.currentState()
        XCTAssertNotNil(state["macOSMajorVersion"] as? Int)
        XCTAssertNotNil(state["functionKeysAreStandard"] as? Bool)
        XCTAssertNoThrow(try JSONSerialization.data(withJSONObject: state))
    }
}
