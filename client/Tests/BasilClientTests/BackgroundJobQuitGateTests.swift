import XCTest
@testable import BasilClient

@MainActor
final class BackgroundJobQuitGateTests: XCTestCase {
    private func settings(stopOnQuit: Bool) -> AgentTaskSettings {
        AgentTaskSettings(
            widgetPosition: nil,
            resultWidgetSize: nil,
            enablePushToTalk: false,
            pushToTalkThresholdMs: 750,
            defaultInputModality: "voice",
            autoReopenOnCompletion: true,
            stopBackgroundJobsOnQuit: stopOnQuit
        )
    }

    private func cache(_ settings: AgentTaskSettings) {
        let original = APIClient.shared.getCachedAgentTaskSettings()
        addTeardownBlock { @MainActor in
            APIClient.shared.cacheAgentTaskSettings(original)
        }
        APIClient.shared.cacheAgentTaskSettings(settings)
    }

    func testQuittingAsksWhileTheSettingIsOffAndNoQuitHasBeenCleared() {
        cache(settings(stopOnQuit: false))

        XCTAssertFalse(BackgroundJobQuitGate.shared.hasResolved)
        XCTAssertTrue(BackgroundJobQuitGate.shared.shouldPrompt)
    }

    func testQuittingNeverAsksWhenThePersonChoseToAlwaysStopJobs() {
        cache(settings(stopOnQuit: true))

        XCTAssertFalse(BackgroundJobQuitGate.shared.shouldPrompt)
    }

    func testResolvingWithoutAPromptClearsTheQuitAtOnceButNotBeforeTheCallerReturns() {
        cache(settings(stopOnQuit: true))
        var result: Bool?
        let answered = expectation(description: "completion called")

        BackgroundJobQuitGate.shared.resolve { proceed in
            result = proceed
            answered.fulfill()
        }

        XCTAssertNil(result, "the completion must not run before resolve returns")
        wait(for: [answered], timeout: 2)
        XCTAssertEqual(result, true)
    }
}
