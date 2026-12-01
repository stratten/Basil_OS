import XCTest
@testable import BasilClient

@MainActor
final class BasilBoardDetachedWindowScreenTests: XCTestCase {
    private let primary = (frame: NSRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: NSRect(x: 0, y: 0, width: 1440, height: 875))
    private let secondary = (frame: NSRect(x: 1440, y: 0, width: 1920, height: 1080), visibleFrame: NSRect(x: 1440, y: 0, width: 1920, height: 1055))

    func testDetachedTabOpensOnTheScreenUnderTheMouse() {
        let frame = BasilBoardWindowController.screenFrame(
            forDetachedTabId: "todos",
            mouseLocation: NSPoint(x: 2000, y: 500),
            screenFrames: [primary, secondary]
        )
        XCTAssertEqual(frame, secondary.visibleFrame)
    }

    func testDetachedTabOnThePrimaryScreenStaysThere() {
        let frame = BasilBoardWindowController.screenFrame(
            forDetachedTabId: "todos",
            mouseLocation: NSPoint(x: 300, y: 300),
            screenFrames: [primary, secondary]
        )
        XCTAssertEqual(frame, primary.visibleFrame)
    }

    func testMainBoardWindowIsNotMovedByTheMouse() {
        let frame = BasilBoardWindowController.screenFrame(
            forDetachedTabId: nil,
            mouseLocation: NSPoint(x: 2000, y: 500),
            screenFrames: [primary, secondary]
        )
        XCTAssertNil(frame)
    }

    func testMouseOutsideEveryScreenFallsBack() {
        let frame = BasilBoardWindowController.screenFrame(
            forDetachedTabId: "todos",
            mouseLocation: NSPoint(x: -5000, y: -5000),
            screenFrames: [primary, secondary]
        )
        XCTAssertNil(frame)
    }
}
