import AppKit
import XCTest
@testable import BasilClient

@MainActor
final class AssistantOutputHistoryWebViewWindowPinTests: XCTestCase {
    func testSetWindowPinnedReachesTheHostAndOnlyARealBooleanCounts() {
        let webView = AssistantOutputHistoryWebView()
        var states: [Bool] = []
        webView.onSetWindowPinned = { states.append($0) }

        webView.handleBridgeBody(["type": "setWindowPinned", "pinned": true])
        webView.handleBridgeBody(["type": "setWindowPinned", "pinned": false])
        webView.handleBridgeBody(["type": "setWindowPinned"])
        webView.handleBridgeBody(["type": "setWindowPinned", "pinned": "true"])
        webView.handleBridgeBody(["type": "setWindowPinned", "pinned": NSNull()])

        XCTAssertEqual(states, [true, false], "a missing value, a string, and null are all dropped")
    }

    func testTheLeadingBandCoversThePinWhenExpandedAndNotWhenCollapsed() {
        XCTAssertEqual(AssistantOutputHistoryWebView.leadingInteractiveWidth(collapsed: false), 118)
        XCTAssertEqual(AssistantOutputHistoryWebView.leadingInteractiveWidth(collapsed: true), 92)
    }

    func testCollapsingAndExpandingReinstallTheStripWithTheMatchingBand() throws {
        let webView = AssistantOutputHistoryWebView()
        var collapsedStates: [Bool] = []
        webView.onToggleChromeCollapse = { collapsedStates.append($0) }
        webView.installDragArea()
        let expandedStrip = try XCTUnwrap(webView.dragAreaView)
        expandedStrip.frame = NSRect(x: 0, y: 0, width: 700, height: 44)
        XCTAssertNil(expandedStrip.hitTest(NSPoint(x: 110, y: 22)), "the pin, the fourth button, must receive the click")
        XCTAssertTrue(expandedStrip.hitTest(NSPoint(x: 400, y: 22)) === expandedStrip)

        webView.handleBridgeBody(["type": "toggleChromeCollapse", "collapsed": true])

        XCTAssertEqual(collapsedStates, [true])
        XCTAssertTrue(webView.isChromeCollapsed)
        XCTAssertNil(expandedStrip.superview, "the old strip is replaced, not stacked")
        let collapsedStrip = try XCTUnwrap(webView.dragAreaView)
        XCTAssertFalse(collapsedStrip === expandedStrip)
        collapsedStrip.frame = NSRect(x: 0, y: 0, width: 300, height: 44)
        XCTAssertNil(collapsedStrip.hitTest(NSPoint(x: 80, y: 22)), "the three remaining buttons still receive clicks")
        XCTAssertTrue(collapsedStrip.hitTest(NSPoint(x: 110, y: 22)) === collapsedStrip, "with no pin, that span drags")

        webView.handleBridgeBody(["type": "toggleChromeCollapse", "collapsed": false])

        XCTAssertEqual(collapsedStates, [true, false])
        XCTAssertFalse(webView.isChromeCollapsed)
        XCTAssertNil(collapsedStrip.superview)
        XCTAssertNotNil(webView.dragAreaView?.superview)
    }

    func testAWindowPinnedThroughTheHostLeavesAllDesktopsAndAnUnpinnedOneJoinsThemAgain() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 100), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.configureFloatingWidget(releasedWhenClosed: false)
        let webView = AssistantOutputHistoryWebView()
        webView.onSetWindowPinned = { [weak window] pinned in window?.applyDesktopPin(pinned) }

        webView.handleBridgeBody(["type": "setWindowPinned", "pinned": true])
        XCTAssertFalse(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.pinned.level)

        webView.handleBridgeBody(["type": "setWindowPinned", "pinned": false])
        XCTAssertTrue(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, BasilWindowTier.workspace.level)
        window.close()
    }
}
