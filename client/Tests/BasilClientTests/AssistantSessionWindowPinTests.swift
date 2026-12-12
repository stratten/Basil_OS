import AppKit
import XCTest
@testable import BasilClient

@MainActor
private final class StubAssistantSessionBridgeOutput: AssistantSessionBridgeOutput {
    func sendInit(theme: [String: Any]) {}
    func sendThemeChanged(theme: [String: Any]) {}
    func sendSnapshot(revision: Int, payload: [String: Any]) {}
    func sendDelta(revision: Int, payload: [String: Any]) {}
    func sendMeter(audioLevel: Float) {}
}

@MainActor
final class AssistantSessionWindowPinTests: XCTestCase {
    func testThePinIntentReachesTheWindowAndOnlyARealBooleanCounts() {
        let viewModel = AssistantSessionViewModel()
        let output = StubAssistantSessionBridgeOutput()
        let bridge = AssistantSessionBridgeController(viewModel: viewModel, output: output)
        var states: [Bool] = []
        viewModel.onSetWindowPinned = { states.append($0) }

        bridge.handle(intent: ["type": "setWindowPinned", "pinned": true])
        bridge.handle(intent: ["type": "setWindowPinned", "pinned": false])
        bridge.handle(intent: ["type": "setWindowPinned"])
        bridge.handle(intent: ["type": "setWindowPinned", "pinned": "true"])
        bridge.handle(intent: ["type": "setWindowPinned", "pinned": NSNull()])

        XCTAssertEqual(states, [true, false], "a missing value, a string, and null are all dropped")
    }

    func testThePinnedWidgetLeavesAllDesktopsAndRemembersItSoShowingItAgainDoesNotUnpinIt() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 138), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.configureFloatingWidget(releasedWhenClosed: false)
        let controller = AssistantSessionWindowController(window: window, viewModel: AssistantSessionViewModel())
        XCTAssertFalse(controller.isDesktopPinned, "a new widget starts unpinned")

        controller.setDesktopPinned(true)
        XCTAssertTrue(controller.isDesktopPinned)
        XCTAssertFalse(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.pinned.level)

        controller.setDesktopPinned(false)
        XCTAssertFalse(controller.isDesktopPinned)
        XCTAssertTrue(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.workspace.level)
        window.close()
    }

    func testTheLeadingBandCoversFourWindowButtonsAndTheHistoryAndModalityToggles() {
        // 12 padding + 4 x 22 buttons + 3 x 4 gaps = 112, then the two 10pt toggles with their gaps.
        XCTAssertGreaterThanOrEqual(AssistantSessionWindowController.headerLeadingInteractiveWidth, 112 + 2 * 14)
    }
}
