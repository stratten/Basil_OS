import AppKit
import XCTest
@testable import BasilClient

@MainActor
final class WindowDesktopPinBridgeMessageTests: XCTestCase {
    private func makeWindow() -> NSWindow {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 100), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.configureFloatingWidget(releasedWhenClosed: false)
        return window
    }

    func testAPinMessageLeavesAllDesktopsAndAnUnpinMessageJoinsThemAgain() {
        let window = makeWindow()

        XCTAssertEqual(window.applyDesktopPin(fromBridgeMessage: ["type": "setWindowPinned", "pinned": true]), true)
        XCTAssertFalse(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.pinned.level)

        XCTAssertEqual(window.applyDesktopPin(fromBridgeMessage: ["type": "setWindowPinned", "pinned": false]), false)
        XCTAssertTrue(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.workspace.level)
        window.close()
    }

    func testAMessageWithoutARealBooleanLeavesTheWindowAsItWas() {
        let window = makeWindow()
        window.applyDesktopPin(true)
        let pinnedBehavior = window.collectionBehavior
        let pinnedLevel = window.level

        XCTAssertNil(window.applyDesktopPin(fromBridgeMessage: ["type": "setWindowPinned"]))
        XCTAssertNil(window.applyDesktopPin(fromBridgeMessage: ["type": "setWindowPinned", "pinned": "false"]))
        XCTAssertNil(window.applyDesktopPin(fromBridgeMessage: ["type": "setWindowPinned", "pinned": NSNull()]))

        XCTAssertEqual(window.collectionBehavior, pinnedBehavior)
        XCTAssertEqual(window.level, pinnedLevel)
        window.close()
    }
}
