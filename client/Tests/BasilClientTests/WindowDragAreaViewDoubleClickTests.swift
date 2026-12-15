import AppKit
import XCTest
@testable import BasilClient

@MainActor
final class WindowDragAreaViewDoubleClickTests: XCTestCase {
    private func mouseDown(clickCount: Int) -> NSEvent {
        NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: NSPoint(x: 300, y: 10),
            modifierFlags: [],
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            eventNumber: 0,
            clickCount: clickCount,
            pressure: 1
        )!
    }

    func testDoubleClickCallsTheHandlerInsteadOfStartingADrag() {
        let view = WindowDragAreaView()
        var calls = 0
        view.onDoubleClick = { calls += 1 }
        view.mouseDown(with: mouseDown(clickCount: 2))
        XCTAssertEqual(calls, 1)
    }

    func testSingleClickDoesNotCallTheHandler() {
        let view = WindowDragAreaView()
        var calls = 0
        view.onDoubleClick = { calls += 1 }
        view.mouseDown(with: mouseDown(clickCount: 1))
        XCTAssertEqual(calls, 0)
    }

    func testDoubleClickWithoutAHandlerIsAPlainDragStart() {
        let view = WindowDragAreaView()
        view.mouseDown(with: mouseDown(clickCount: 2))
    }

    func testDoubleClickOnResizableWindowFillsAndRestoresAcrossReinstalledDragAreas() throws {
        guard let screen = NSScreen.main else { throw XCTSkip("No screen is available to host a window.") }
        let visibleFrame = screen.visibleFrame
        let start = NSRect(x: visibleFrame.minX + 80, y: visibleFrame.minY + 80, width: 640, height: 420)
        let window = NSWindow(contentRect: start, styleMask: [.borderless, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 400, height: 300)
        window.setFrame(start, display: false)
        defer { window.close() }

        let firstDragView = WindowDragAreaView()
        firstDragView.doubleClickActionProvider = { .fill }
        window.contentView?.addSubview(firstDragView)

        firstDragView.mouseDown(with: mouseDown(clickCount: 2))
        waitUntil { !WindowFillController.shared(for: window).isAnimating }
        XCTAssertTrue(WindowFillController.isWindowFilled(window))
        XCTAssertEqual(window.frame.width, visibleFrame.width, accuracy: 2)
        XCTAssertEqual(window.frame.height, visibleFrame.height, accuracy: 2)

        // Simulate hosts like BasilBoardWebView and MeetingAssistantWebView recreating their drag strip; the shared per-window controller must keep the saved restore frame.
        firstDragView.removeFromSuperview()
        let replacementDragView = WindowDragAreaView()
        replacementDragView.doubleClickActionProvider = { .fill }
        window.contentView?.addSubview(replacementDragView)

        replacementDragView.mouseDown(with: mouseDown(clickCount: 2))
        waitUntil { !WindowFillController.shared(for: window).isAnimating }
        XCTAssertFalse(WindowFillController.isWindowFilled(window))
        XCTAssertEqual(window.frame.origin.x, start.origin.x, accuracy: 2)
        XCTAssertEqual(window.frame.origin.y, start.origin.y, accuracy: 2)
        XCTAssertEqual(window.frame.width, start.width, accuracy: 2)
        XCTAssertEqual(window.frame.height, start.height, accuracy: 2)
    }

    func testDoubleClickDoesNotFillWhenCollapsedOrOptedOutOrNonResizable() throws {
        guard let screen = NSScreen.main else { throw XCTSkip("No screen is available to host a window.") }
        let visibleFrame = screen.visibleFrame
        let start = NSRect(x: visibleFrame.minX + 80, y: visibleFrame.minY + 80, width: 640, height: 420)

        // 1. Collapsed window
        let collapsedWindow = NSWindow(contentRect: start, styleMask: [.borderless, .resizable], backing: .buffered, defer: false)
        collapsedWindow.isReleasedWhenClosed = false
        collapsedWindow.setFrame(start, display: false)
        defer { collapsedWindow.close() }
        let collapseController = WindowCollapseController(
            window: collapsedWindow,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: start.size
        )
        collapseController.setCollapsed(true, animated: false)
        let collapsedFrame = collapsedWindow.frame
        let collapsedDragView = WindowDragAreaView()
        collapsedDragView.doubleClickActionProvider = { .fill }
        collapsedWindow.contentView?.addSubview(collapsedDragView)
        collapsedDragView.mouseDown(with: mouseDown(clickCount: 2))
        XCTAssertFalse(WindowFillController.isWindowFilled(collapsedWindow))
        XCTAssertEqual(collapsedWindow.frame.width, collapsedFrame.width, accuracy: 2)
        XCTAssertEqual(collapsedWindow.frame.height, collapsedFrame.height, accuracy: 2)

        // 2. Opted-out compact resizable window
        let optedOutWindow = NSWindow(contentRect: start, styleMask: [.borderless, .resizable], backing: .buffered, defer: false)
        optedOutWindow.isReleasedWhenClosed = false
        optedOutWindow.setFrame(start, display: false)
        defer { optedOutWindow.close() }
        let optedOutDragView = WindowDragAreaView(enablesDoubleClickFill: false)
        optedOutDragView.doubleClickActionProvider = { .fill }
        optedOutWindow.contentView?.addSubview(optedOutDragView)
        optedOutDragView.mouseDown(with: mouseDown(clickCount: 2))
        XCTAssertFalse(WindowFillController.isWindowFilled(optedOutWindow))
        XCTAssertEqual(optedOutWindow.frame.width, start.width, accuracy: 2)

        // 3. Non-resizable window
        let fixedWindow = NSWindow(contentRect: start, styleMask: [.borderless], backing: .buffered, defer: false)
        fixedWindow.isReleasedWhenClosed = false
        fixedWindow.setFrame(start, display: false)
        defer { fixedWindow.close() }
        let fixedDragView = WindowDragAreaView()
        fixedDragView.doubleClickActionProvider = { .fill }
        fixedWindow.contentView?.addSubview(fixedDragView)
        fixedDragView.mouseDown(with: mouseDown(clickCount: 2))
        XCTAssertFalse(WindowFillController.isWindowFilled(fixedWindow))
        XCTAssertEqual(fixedWindow.frame.width, start.width, accuracy: 2)
    }

    private func waitUntil(_ condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(5)
        while !condition() && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.02))
        }
    }
}
