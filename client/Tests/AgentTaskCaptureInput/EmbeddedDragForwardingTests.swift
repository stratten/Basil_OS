import AppKit
import XCTest
@testable import BasilClient

@MainActor
final class EmbeddedDragForwardingTests: XCTestCase {
    private final class SpyDragView: NSView {
        var events: [String] = []

        override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
            events.append("entered")
            return .copy
        }

        override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
            events.append("updated")
            return .copy
        }

        override func draggingExited(_ sender: NSDraggingInfo?) {
            events.append("exited")
        }

        override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
            events.append("prepare")
            return true
        }

        override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
            events.append("perform")
            return true
        }

        override func concludeDragOperation(_ sender: NSDraggingInfo?) {
            events.append("conclude")
        }
    }

    private final class StubDraggingInfo: NSObject, NSDraggingInfo {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("EmbeddedDragForwardingTests-\(UUID().uuidString)"))
        var draggingDestinationWindow: NSWindow? { nil }
        var draggingSourceOperationMask: NSDragOperation { .copy }
        var draggingLocation: NSPoint { .zero }
        var draggedImageLocation: NSPoint { .zero }
        var draggedImage: NSImage? { nil }
        var draggingPasteboard: NSPasteboard { pasteboard }
        var draggingSource: Any? { nil }
        var draggingSequenceNumber: Int { 1 }
        var draggingFormation: NSDraggingFormation = .default
        var animatesToDestination = false
        var numberOfValidItemsForDrop = 0
        var springLoadingHighlight: NSSpringLoadingHighlight { .none }
        func slideDraggedImage(to screenPoint: NSPoint) {}
        func enumerateDraggingItems(options enumOpts: NSDraggingItemEnumerationOptions, for view: NSView?, classes classArray: [AnyClass], searchOptions: [NSPasteboard.ReadingOptionKey: Any], using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void) {}
        func resetSpringLoading() {}
    }

    // A drag that is not forwarded falls through to WebKit's own handling, which sends the web process a message and waits for its reply. Destroying the web view while that reply is pending crashes WebKit itself (a null dereference while it shuts the web process down, seen as signal 11 in whichever test runs next), so these views are kept for the rest of the test run instead of being released at the end of each test.
    private static var retainedWebViews: [FirstClickWebView] = []

    private func makeWebView() -> FirstClickWebView {
        let webView = FirstClickWebView(frame: .zero, configuration: BasilWebViewConfigurationFactory.makeConfiguration())
        Self.retainedWebViews.append(webView)
        return webView
    }

    private func makeOuterView(forwardingTo inner: NSView?) -> FirstClickWebView {
        let outer = makeWebView()
        outer.embeddedDragDestination = { _ in inner }
        return outer
    }

    func testDragOverAnEmbeddedViewIsPassedToItWholeSession() {
        let inner = SpyDragView()
        let outer = makeOuterView(forwardingTo: inner)
        let info = StubDraggingInfo()

        XCTAssertEqual(outer.draggingEntered(info), .copy)
        XCTAssertEqual(outer.draggingUpdated(info), .copy)
        XCTAssertTrue(outer.prepareForDragOperation(info))
        XCTAssertTrue(outer.performDragOperation(info))
        outer.concludeDragOperation(info)

        XCTAssertEqual(inner.events, ["entered", "updated", "prepare", "perform", "conclude"])
    }

    func testTheEmbeddedViewIsToldWhenTheDragLeaves() {
        let inner = SpyDragView()
        let outer = makeOuterView(forwardingTo: inner)
        let info = StubDraggingInfo()

        _ = outer.draggingEntered(info)
        outer.draggingExited(info)

        XCTAssertEqual(inner.events, ["entered", "exited"])
    }

    func testDragMovingOffTheEmbeddedViewLeavesItAndStopsForwarding() {
        let inner = SpyDragView()
        var current: NSView? = inner
        let outer = makeWebView()
        outer.embeddedDragDestination = { _ in current }
        let info = StubDraggingInfo()
        var dropped: [String] = []
        outer.onFilesDropped = { dropped.append(contentsOf: $0) }

        _ = outer.draggingEntered(info)
        current = nil
        _ = outer.draggingUpdated(info)
        _ = outer.performDragOperation(info)

        XCTAssertEqual(inner.events, ["entered", "exited"])
        XCTAssertEqual(dropped, [], "A drop that lands outside the embedded view must not reach it.")
    }

    func testWithoutAnEmbeddedViewTheOuterViewHandlesTheDropItself() throws {
        let outer = makeOuterView(forwardingTo: nil)
        let info = StubDraggingInfo()
        let url = URL(fileURLWithPath: "/tmp/embedded-drag-forwarding-test.txt")
        XCTAssertTrue(info.pasteboard.writeObjects([url as NSURL]))
        var dropped: [String] = []
        outer.onFilesDropped = { dropped.append(contentsOf: $0) }

        _ = outer.performDragOperation(info)

        XCTAssertEqual(dropped, [url.path])
    }
}
