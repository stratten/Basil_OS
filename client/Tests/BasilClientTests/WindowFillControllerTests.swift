import AppKit
import XCTest
@testable import BasilClient

final class WindowFillControllerTests: XCTestCase {
    private let visible = NSRect(x: 0, y: 25, width: 1600, height: 875)
    private let noLimit = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)

    func testFillTargetCoversTheVisibleAreaWhenTheWindowHasNoLimit() {
        let target = WindowFillController.fillTarget(visibleFrame: visible, minSize: NSSize(width: 400, height: 300), maxSize: noLimit)
        XCTAssertEqual(target, visible)
    }

    func testFillTargetRespectsTheWindowMaximumAndAnchorsToTheTopLeft() {
        let target = WindowFillController.fillTarget(visibleFrame: visible, minSize: NSSize(width: 400, height: 300), maxSize: NSSize(width: 1000, height: 600))
        XCTAssertEqual(target, NSRect(x: 0, y: 300, width: 1000, height: 600))
    }

    func testFillTargetNeverGoesBelowTheMinimum() {
        let target = WindowFillController.fillTarget(visibleFrame: NSRect(x: 0, y: 0, width: 300, height: 200), minSize: NSSize(width: 400, height: 300), maxSize: noLimit)
        XCTAssertEqual(target.size, NSSize(width: 300, height: 200))
    }

    func testIsFilledOnlyWhenTheFrameMatchesTheFilledFrame() {
        let filled = NSRect(x: 0, y: 25, width: 1600, height: 875)
        XCTAssertTrue(WindowFillController.isFilled(current: filled, filled: filled))
        XCTAssertTrue(WindowFillController.isFilled(current: filled.offsetBy(dx: 1, dy: -1), filled: filled))
        XCTAssertFalse(WindowFillController.isFilled(current: filled.offsetBy(dx: 40, dy: 0), filled: filled))
        XCTAssertFalse(WindowFillController.isFilled(current: NSRect(x: 0, y: 25, width: 1200, height: 875), filled: filled))
        XCTAssertFalse(WindowFillController.isFilled(current: filled, filled: nil))
    }

    func testRestoreTargetKeepsASavedFrameThatIsStillOnScreen() {
        let saved = NSRect(x: 200, y: 200, width: 800, height: 600)
        XCTAssertEqual(WindowFillController.restoreTarget(saved: saved, visibleFrames: [visible], fallbackVisibleFrame: visible), saved)
    }

    func testRestoreTargetBringsAFrameFromAMissingScreenBackOnScreen() {
        let saved = NSRect(x: 3000, y: 200, width: 800, height: 600)
        let target = WindowFillController.restoreTarget(saved: saved, visibleFrames: [visible], fallbackVisibleFrame: visible)
        XCTAssertEqual(target, NSRect(x: 800, y: 200, width: 800, height: 600))
        XCTAssertTrue(visible.contains(target))
    }

    func testRestoreTargetShrinksAFrameLargerThanTheFallbackScreen() {
        let saved = NSRect(x: 3000, y: 0, width: 3000, height: 2000)
        let target = WindowFillController.restoreTarget(saved: saved, visibleFrames: [visible], fallbackVisibleFrame: visible)
        XCTAssertEqual(target, visible)
    }

    /// Drives a real borderless window through fill and restore, the path a double-click takes.
    @MainActor
    func testFillThenRestoreMovesARealWindowAndBack() throws {
        guard let screen = NSScreen.main else { throw XCTSkip("No screen is available to host a window.") }
        let visibleFrame = screen.visibleFrame
        let start = NSRect(x: visibleFrame.minX + 80, y: visibleFrame.minY + 80, width: 640, height: 420)
        let window = NSWindow(contentRect: start, styleMask: [.borderless, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 400, height: 300)
        window.setFrame(start, display: false)
        defer { window.close() }

        let controller = WindowFillController(window: window)
        XCTAssertFalse(controller.isFilled)

        controller.toggleFill()
        waitUntil { !controller.isAnimating }
        XCTAssertTrue(controller.isFilled)
        XCTAssertEqual(window.frame.width, visibleFrame.width, accuracy: 2)
        XCTAssertEqual(window.frame.height, visibleFrame.height, accuracy: 2)

        controller.toggleFill()
        waitUntil { !controller.isAnimating }
        XCTAssertFalse(controller.isFilled)
        XCTAssertEqual(window.frame.origin.x, start.origin.x, accuracy: 2)
        XCTAssertEqual(window.frame.origin.y, start.origin.y, accuracy: 2)
        XCTAssertEqual(window.frame.size.width, start.width, accuracy: 2)
        XCTAssertEqual(window.frame.size.height, start.height, accuracy: 2)
    }

    /// A window the user moved after a fill is no longer filled, so the next double-click fills again instead of restoring a stale frame.
    @MainActor
    func testAFilledWindowThatWasMovedFillsAgainInsteadOfRestoring() throws {
        guard let screen = NSScreen.main else { throw XCTSkip("No screen is available to host a window.") }
        let visibleFrame = screen.visibleFrame
        let start = NSRect(x: visibleFrame.minX + 80, y: visibleFrame.minY + 80, width: 640, height: 420)
        let window = NSWindow(contentRect: start, styleMask: [.borderless, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.setFrame(start, display: false)
        defer { window.close() }

        let controller = WindowFillController(window: window)
        controller.toggleFill()
        waitUntil { !controller.isAnimating }
        window.setFrame(NSRect(x: visibleFrame.minX + 200, y: visibleFrame.minY + 120, width: 900, height: 500), display: false)
        XCTAssertFalse(controller.isFilled)

        controller.toggleFill()
        waitUntil { !controller.isAnimating }
        XCTAssertTrue(controller.isFilled)
        XCTAssertEqual(window.frame.width, visibleFrame.width, accuracy: 2)
    }

    /// Spins the run loop until `condition` holds or five seconds pass; the fill animates through the run loop.
    @MainActor
    private func waitUntil(_ condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(5)
        while !condition() && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.02))
        }
    }

    func testDoubleClickSettingMapsTheSystemValues() {
        XCTAssertEqual(WindowFillController.actionForSetting(actionOnDoubleClick: "Maximize", miniaturizeOnDoubleClick: nil), .fill)
        XCTAssertEqual(WindowFillController.actionForSetting(actionOnDoubleClick: "Minimize", miniaturizeOnDoubleClick: nil), .minimize)
        XCTAssertEqual(WindowFillController.actionForSetting(actionOnDoubleClick: "None", miniaturizeOnDoubleClick: nil), .none)
    }

    func testDoubleClickSettingFallsBackToTheOlderBooleanThenToFill() {
        XCTAssertEqual(WindowFillController.actionForSetting(actionOnDoubleClick: nil, miniaturizeOnDoubleClick: true), .minimize)
        XCTAssertEqual(WindowFillController.actionForSetting(actionOnDoubleClick: nil, miniaturizeOnDoubleClick: false), .fill)
        XCTAssertEqual(WindowFillController.actionForSetting(actionOnDoubleClick: nil, miniaturizeOnDoubleClick: nil), .fill)
        XCTAssertEqual(WindowFillController.actionForSetting(actionOnDoubleClick: "Unknown", miniaturizeOnDoubleClick: nil), .fill)
    }
}
