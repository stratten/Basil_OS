import XCTest
@testable import BasilClient

final class CaptureWindowControllerConfigurationTests: XCTestCase {
    @MainActor
    func testPreservesProvidedTaskIdAndUsesTextWindowSize() {
        let setup = AgentTaskCaptureInputWindowController.initialCaptureSetup(
            preGeneratedAgentTaskId: "task-123",
            modality: .text,
            textScale: 1.0
        )

        XCTAssertEqual(setup.agentTaskId, "task-123")
        // Matches the archived `AgentTaskCaptureWidget.swift`'s text-mode
        // `minWidth: 280` / `dynamicHeight` base of 235 exactly.
        XCTAssertEqual(setup.windowSize, NSSize(width: 280, height: 235))
    }

    @MainActor
    func testGeneratesTaskIdAndUsesVoiceWindowSizeWhenNoIdIsProvided() {
        let setup = AgentTaskCaptureInputWindowController.initialCaptureSetup(
            preGeneratedAgentTaskId: nil,
            modality: .voice,
            textScale: 1.0
        )

        XCTAssertFalse(setup.agentTaskId.isEmpty)
        // Matches the archived `AgentTaskCaptureWidget.swift`'s voice-mode
        // `minWidth/maxWidth: 160` / `dynamicHeight` base of 206 exactly.
        XCTAssertEqual(setup.windowSize, NSSize(width: 160, height: 206))
    }

    @MainActor
    func testWindowSizeGrowsWithTheTextSizeSoTheAttachLineIsNotPushedOut() {
        let voice = AgentTaskCaptureInputWindowController.initialCaptureSetup(preGeneratedAgentTaskId: "t", modality: .voice, textScale: 1.4)
        XCTAssertEqual(voice.windowSize, NSSize(width: 224, height: 288))
        let text = AgentTaskCaptureInputWindowController.initialCaptureSetup(preGeneratedAgentTaskId: "t", modality: .text, textScale: 1.25)
        XCTAssertEqual(text.windowSize, NSSize(width: 350, height: 294))
    }

    @MainActor
    func testTextSmallerThanTheBaseKeepsTheBaseSize() {
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.scaledPanelSize(isTextEntryMode: false, textScale: 0.9),
            NSSize(width: 160, height: 206)
        )
    }

    @MainActor
    func testOnlyTextEntryCanBeDraggedToASize() {
        XCTAssertTrue(AgentTaskCaptureInputWindowController.isUserResizable(isTextEntryMode: true))
        XCTAssertFalse(AgentTaskCaptureInputWindowController.isUserResizable(isTextEntryMode: false))
        XCTAssertTrue(AgentTaskCaptureInputWindowController.styleMask(isTextEntryMode: true).contains(.resizable))
        XCTAssertFalse(AgentTaskCaptureInputWindowController.styleMask(isTextEntryMode: false).contains(.resizable))
        XCTAssertTrue(AgentTaskCaptureInputWindowController.styleMask(isTextEntryMode: false).contains(.miniaturizable))
    }

    @MainActor
    func testADragMadeInTextEntryDoesNotHoldTheVoiceWindowAtThatSize() {
        let dragged = NSSize(width: 600, height: 500)
        let voiceMin = NSSize(width: 160, height: 206)
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.sizeFloor(minSize: voiceMin, userExpandedSize: dragged, isTextEntryMode: false),
            voiceMin
        )
        let textMin = NSSize(width: 280, height: 235)
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.sizeFloor(minSize: textMin, userExpandedSize: dragged, isTextEntryMode: true),
            dragged
        )
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.sizeFloor(minSize: textMin, userExpandedSize: NSSize(width: 100, height: 100), isTextEntryMode: true),
            textMin
        )
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.sizeFloor(minSize: textMin, userExpandedSize: nil, isTextEntryMode: true),
            textMin
        )
    }

    @MainActor
    func testNativeModelPickerPopoverUsesTranscriptMenuDimensions() {
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.nativeModelPickerPopoverContentSize(forModelCount: 1),
            NSSize(width: 210, height: 70)
        )
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.nativeModelPickerPopoverContentSize(forModelCount: 4),
            NSSize(width: 210, height: 146)
        )
        XCTAssertEqual(
            AgentTaskCaptureInputWindowController.nativeModelPickerPopoverContentSize(forModelCount: 100),
            NSSize(width: 210, height: 260)
        )
    }
}
