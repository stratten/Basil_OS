import XCTest
@testable import BasilClient

final class BackgroundJobQuitSettingsTests: XCTestCase {
    private func decode(_ json: String) throws -> AgentTaskSettings {
        try JSONDecoder().decode(AgentTaskSettings.self, from: Data(json.utf8))
    }

    func testAPayloadFromAnOlderBackendDecodesAsAskOnQuit() throws {
        let settings = try decode(#"{"enable_push_to_talk": true}"#)

        XCTAssertFalse(settings.stopBackgroundJobsOnQuit)
    }

    func testTheBackendKeyIsRead() throws {
        let settings = try decode(#"{"stop_background_jobs_on_quit": true}"#)

        XCTAssertTrue(settings.stopBackgroundJobsOnQuit)
    }

    func testEncodingWritesTheBackendKeyForWholeObjectUpdates() throws {
        let settings = AgentTaskSettings(
            widgetPosition: nil,
            resultWidgetSize: nil,
            enablePushToTalk: false,
            pushToTalkThresholdMs: 750,
            defaultInputModality: "voice",
            autoReopenOnCompletion: true,
            stopBackgroundJobsOnQuit: true
        )

        let data = try JSONEncoder().encode(settings)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])

        XCTAssertEqual(object["stop_background_jobs_on_quit"] as? Bool, true)
        XCTAssertEqual(object["auto_reopen_on_completion"] as? Bool, true)
    }

    func testTheSettingsPayloadCarriesTheSettingAndDefaultsItOff() {
        let defaults = ReasoningDefaultsSettingsPayloadBuilder.makeSettingsPayload(
            localModels: [], apiModels: [], customModels: [],
            selectedModelId: "", useApiModels: false,
            closeAssistantSessionOnInsert: false, assistantOutputPasteMode: .always, useRegionSelection: false,
            agentTaskDefaultModality: .voice, agentTaskAutoReopenOnCompletion: true,
            agentTaskPushToTalk: false, agentTaskPushToTalkThreshold: 750,
            assistantSessionDefaultModality: .speak, assistantSessionPushToTalk: false,
            assistantSessionPushToTalkThreshold: 750
        )
        XCTAssertEqual(defaults["agentTaskStopBackgroundJobsOnQuit"] as? Bool, false)

        let enabled = ReasoningDefaultsSettingsPayloadBuilder.makeSettingsPayload(
            localModels: [], apiModels: [], customModels: [],
            selectedModelId: "", useApiModels: false,
            closeAssistantSessionOnInsert: false, assistantOutputPasteMode: .always, useRegionSelection: false,
            agentTaskDefaultModality: .voice, agentTaskAutoReopenOnCompletion: true,
            agentTaskPushToTalk: false, agentTaskPushToTalkThreshold: 750,
            assistantSessionDefaultModality: .speak, assistantSessionPushToTalk: false,
            assistantSessionPushToTalkThreshold: 750,
            agentTaskStopBackgroundJobsOnQuit: true
        )
        XCTAssertEqual(enabled["agentTaskStopBackgroundJobsOnQuit"] as? Bool, true)
    }
}
