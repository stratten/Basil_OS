import AppKit
import XCTest
@testable import BasilClient

@MainActor
final class BasilBoardWebViewWindowPinTests: XCTestCase {
    func testRequestWindowPinnedReachesTheHostAndOnlyARealBooleanCounts() {
        let webView = BasilBoardWebView()
        var states: [Bool] = []
        webView.onSetWindowPinned = { states.append($0) }

        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowPinned", "pinned": true])
        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowPinned", "pinned": false])
        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowPinned"])
        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowPinned", "pinned": "true"])
        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowPinned", "pinned": NSNull()])

        XCTAssertEqual(states, [true, false], "a missing value, a string, and null are all dropped")
    }

    func testTheLeadingBandCoversThePinWhenExpandedAndNotWhenCollapsed() {
        XCTAssertEqual(BasilBoardWebView.leadingInteractiveWidth(entryPage: .basilBoard, collapsed: false), 110)
        XCTAssertEqual(BasilBoardWebView.leadingInteractiveWidth(entryPage: .basilBoard, collapsed: true), 84)
        XCTAssertEqual(BasilBoardWebView.leadingInteractiveWidth(entryPage: .conversation, collapsed: false), 135)
        XCTAssertEqual(BasilBoardWebView.leadingInteractiveWidth(entryPage: .conversation, collapsed: true), 109)
    }

    func testCollapsingAndExpandingReinstallTheStripWithTheMatchingBand() throws {
        let webView = BasilBoardWebView()
        var collapseRequests = 0
        var expandRequests = 0
        webView.onCollapseRequested = { collapseRequests += 1 }
        webView.onExpandRequested = { expandRequests += 1 }
        webView.installDragArea()
        let expandedStrip = try XCTUnwrap(webView.dragAreaView)
        expandedStrip.frame = NSRect(x: 0, y: 0, width: 900, height: 44)
        XCTAssertNil(expandedStrip.hitTest(NSPoint(x: 100, y: 22)), "the pin, the fourth button, must receive the click")
        XCTAssertTrue(expandedStrip.hitTest(NSPoint(x: 400, y: 22)) === expandedStrip)

        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowCollapse"])

        XCTAssertEqual(collapseRequests, 1)
        XCTAssertTrue(webView.isChromeCollapsed)
        XCTAssertNil(expandedStrip.superview, "the old strip is replaced, not stacked")
        let collapsedStrip = try XCTUnwrap(webView.dragAreaView)
        XCTAssertFalse(collapsedStrip === expandedStrip)
        collapsedStrip.frame = NSRect(x: 0, y: 0, width: 300, height: 44)
        XCTAssertNil(collapsedStrip.hitTest(NSPoint(x: 70, y: 22)), "the three remaining buttons still receive clicks")
        XCTAssertTrue(collapsedStrip.hitTest(NSPoint(x: 100, y: 22)) === collapsedStrip, "with no pin, that span drags")

        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowExpand"])

        XCTAssertEqual(expandRequests, 1)
        XCTAssertFalse(webView.isChromeCollapsed)
        XCTAssertNil(collapsedStrip.superview)
        XCTAssertNotNil(webView.dragAreaView?.superview)
    }

    func testAWindowPinnedThroughTheHostLeavesAllDesktopsAndAnUnpinnedOneJoinsThemAgain() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 100), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.configureFloatingWidget(releasedWhenClosed: false)
        let webView = BasilBoardWebView()
        webView.onSetWindowPinned = { [weak window] pinned in window?.applyDesktopPin(pinned) }

        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowPinned", "pinned": true])
        XCTAssertFalse(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.pinned.level)

        webView.handleMessage(name: "basilBoardBridge", body: ["type": "requestWindowPinned", "pinned": false])
        XCTAssertTrue(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.workspace.level)
        window.close()
    }
}
