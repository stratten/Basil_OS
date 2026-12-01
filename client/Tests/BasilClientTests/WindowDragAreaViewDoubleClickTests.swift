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
}
