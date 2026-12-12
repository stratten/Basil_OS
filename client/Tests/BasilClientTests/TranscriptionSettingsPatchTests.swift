import XCTest
@testable import BasilClient

final class TranscriptionSettingsPatchTests: XCTestCase {
    private func body(of change: TranscriptionSettingsPatch) throws -> [String: Any] {
        let data = try change.encodedBody()
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func storedSettings() throws -> TranscriptionSettings {
        let json = """
        {"model_unload_delay":60,"auto_paste":true,"auto_close_on_paste":false,"language":"fr",
         "selected_model":"whisper-1","widget_size":[500,300],"widget_position":[1.5,2.5,3],
         "is_widget_minimized":false,"enable_push_to_talk":false,"push_to_talk_threshold_ms":750}
        """
        return try JSONDecoder().decode(TranscriptionSettings.self, from: Data(json.utf8))
    }

    func testSizePatchSendsOnlyTheWidgetSize() throws {
        let sent = try body(of: TranscriptionSettingsPatch(widgetSize: WidgetSize(width: 640, height: 480)))

        XCTAssertEqual(Set(sent.keys), ["widget_size"])
        XCTAssertEqual(sent["widget_size"] as? [Int], [640, 480])
    }

    func testPositionPatchSendsOnlyThePositionAndScreen() throws {
        let sent = try body(of: TranscriptionSettingsPatch(widgetPosition: WidgetPosition(x: 10.5, y: 20.25, screenID: 2)))

        XCTAssertEqual(Set(sent.keys), ["widget_position"])
        let values = try XCTUnwrap(sent["widget_position"] as? [NSNumber])
        XCTAssertEqual(values.map { $0.doubleValue }, [10.5, 20.25, 2])
    }

    func testMinimizedFalseIsSentAndNotOmitted() throws {
        let sent = try body(of: TranscriptionSettingsPatch(isWidgetMinimized: false))

        XCTAssertEqual(Set(sent.keys), ["is_widget_minimized"])
        XCTAssertEqual(sent["is_widget_minimized"] as? Bool, false)
    }

    func testEmptyPatchEncodesAnEmptyObject() throws {
        XCTAssertTrue(try body(of: TranscriptionSettingsPatch()).isEmpty)
    }

    func testUpdateResponseDecodesTheFullMergedSettings() throws {
        let json = """
        {"status":"updated","message":"ok","updated_settings":{"model_unload_delay":60,"auto_paste":true,
         "auto_close_on_paste":false,"language":"fr","selected_model":"whisper-1","widget_size":[640,480],
         "widget_position":null,"is_widget_minimized":true,"enable_push_to_talk":false,"push_to_talk_threshold_ms":750}}
        """

        let response = try JSONDecoder().decode(TranscriptionSettingsUpdateResponse.self, from: Data(json.utf8))

        XCTAssertEqual(response.status, "updated")
        XCTAssertEqual(response.updatedSettings.widgetSize, WidgetSize(width: 640, height: 480))
        XCTAssertNil(response.updatedSettings.widgetPosition)
        XCTAssertTrue(response.updatedSettings.isWidgetMinimized)
        XCTAssertEqual(response.updatedSettings.language, "fr")
    }

    func testApplyingAPatchChangesOnlyTheNamedFields() throws {
        let stored = try storedSettings()

        let updated = stored.applying(TranscriptionSettingsPatch(widgetSize: WidgetSize(width: 700, height: 520)))

        XCTAssertEqual(updated.widgetSize, WidgetSize(width: 700, height: 520))
        XCTAssertEqual(updated.widgetPosition, stored.widgetPosition)
        XCTAssertEqual(updated.isWidgetMinimized, stored.isWidgetMinimized)
        XCTAssertEqual(updated.language, "fr")
        XCTAssertTrue(updated.autoPaste)
        XCTAssertEqual(updated.selectedModel, "whisper-1")
    }
}
