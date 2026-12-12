import XCTest
@testable import BasilClient

@MainActor
final class WindowCollapseControllerTests: XCTestCase {
    private func makeWindow(frame: NSRect) -> NSWindow {
        let window = NSWindow(
            contentRect: frame,
            styleMask: [.borderless, .resizable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.setFrame(frame, display: false)
        return window
    }

    func testCollapseShrinksToClampedCompactSize() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600)
        )

        controller.setCollapsed(true, animated: false)

        XCTAssertTrue(controller.isCollapsed)
        XCTAssertEqual(window.frame.width, 300, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 64, accuracy: 0.5)
    }

    func testCollapseClampsWidthToNarrowerWindow() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 250, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600)
        )

        controller.setCollapsed(true, animated: false)

        XCTAssertEqual(window.frame.width, 250, accuracy: 0.5)
    }

    func testExpandRestoresPriorExpandedFrame() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 500, height: 400)
        )

        controller.setCollapsed(true, animated: false)
        controller.setCollapsed(false, animated: false)

        XCTAssertFalse(controller.isCollapsed)
        XCTAssertEqual(window.frame.width, 700, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 600, accuracy: 0.5)
    }

    func testToggleFlipsCollapsedState() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600)
        )

        controller.toggle()
        XCTAssertTrue(controller.isCollapsed)
        controller.toggle()
        XCTAssertFalse(controller.isCollapsed)
    }

    func testCollapsePreferredCompactSizeOverridesConstructorDefault() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600)
        )

        controller.setCollapsed(true, preferredCompactSize: NSSize(width: 220, height: 90), animated: false)

        XCTAssertTrue(controller.isCollapsed)
        XCTAssertEqual(window.frame.width, 220, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 90, accuracy: 0.5)
    }

    func testExpandFallbackExpandedSizeOverridesConstructorDefault() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600)
        )

        controller.setCollapsed(true, animated: false)
        controller.setCollapsed(false, fallbackExpandedSize: NSSize(width: 500, height: 450), animated: false)

        XCTAssertFalse(controller.isCollapsed)
        XCTAssertEqual(window.frame.width, 500, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 450, accuracy: 0.5)
    }

    func testConstructorCompactSizeIsScaledForEnlargedText() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600),
            textScaleProvider: { 1.25 }
        )

        controller.setCollapsed(true, animated: false)

        XCTAssertEqual(window.frame.width, 375, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 80, accuracy: 0.5)
    }

    func testConstructorCompactSizeKeepsTheBaseSizeAtNinetyPercent() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600),
            textScaleProvider: { 0.9 }
        )

        controller.setCollapsed(true, animated: false)

        XCTAssertEqual(window.frame.width, 300, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 64, accuracy: 0.5)
    }

    func testAnAlreadyCollapsedWindowCanGrowWhenTheRequestedSizeGrows() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 700, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600)
        )

        controller.setCollapsed(true, preferredCompactSize: NSSize(width: 300, height: 78), animated: false)
        controller.setCollapsed(true, preferredCompactSize: NSSize(width: 375, height: 98), animated: false)

        XCTAssertEqual(window.frame.width, 375, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 98, accuracy: 0.5)
    }

    func testACollapseFromExpandedStillNeverBecomesWiderThanTheWindowWas() {
        let window = makeWindow(frame: NSRect(x: 100, y: 100, width: 250, height: 600))
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 300, height: 64),
            fallbackExpandedSize: NSSize(width: 700, height: 600),
            textScaleProvider: { 1.4 }
        )

        controller.setCollapsed(true, animated: false)

        XCTAssertEqual(window.frame.width, 250, accuracy: 0.5)
    }

    /// A window created already compact has no saved collapse state. Expanding it must still end at the requested size, anchored at the compact window's top-left corner and inside the screen, even when the compact window sits at the top of the screen.
    func testExpandOfWindowCreatedCompactEndsAtRequestedSizeInsideScreenWithoutBlocking() async throws {
        let visibleFrame = try XCTUnwrap(NSScreen.main?.visibleFrame)
        let compactFrame = NSRect(x: visibleFrame.minX + 300, y: visibleFrame.maxY - 80, width: 142, height: 73)
        let window = makeWindow(frame: compactFrame)
        window.minSize = NSSize(width: 300, height: 200)
        window.contentMinSize = NSSize(width: 300, height: 200)
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 142, height: 73),
            fallbackExpandedSize: NSSize(width: 500, height: 300),
            textScaleProvider: { 1 }
        )

        controller.setCollapsed(false, fallbackExpandedSize: NSSize(width: 500, height: 300))
        // The animator proxy returns before the animation ends; the frame is only final once the run loop has serviced it.
        let deadline = Date().addingTimeInterval(3)
        while window.frame.width < 499.5 && Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        XCTAssertEqual(window.frame.width, 500, accuracy: 0.5)
        XCTAssertEqual(window.frame.height, 300, accuracy: 0.5)
        XCTAssertEqual(window.frame.minX, compactFrame.minX, accuracy: 0.5)
        XCTAssertTrue(visibleFrame.contains(window.frame), "The expanded window \(window.frame) must be inside the visible screen \(visibleFrame).")
    }

    func testExpandOfWindowCreatedCompactWithoutAnimationIsImmediate() throws {
        let visibleFrame = try XCTUnwrap(NSScreen.main?.visibleFrame)
        let window = makeWindow(frame: NSRect(x: visibleFrame.minX + 300, y: visibleFrame.maxY - 80, width: 142, height: 73))
        window.minSize = NSSize(width: 300, height: 200)
        let controller = WindowCollapseController(
            window: window,
            compactSize: NSSize(width: 142, height: 73),
            fallbackExpandedSize: NSSize(width: 500, height: 300),
            textScaleProvider: { 1 }
        )

        controller.setCollapsed(false, fallbackExpandedSize: NSSize(width: 500, height: 300), animated: false)

        XCTAssertEqual(window.frame.size.width, 500, accuracy: 0.5)
        XCTAssertEqual(window.frame.size.height, 300, accuracy: 0.5)
        XCTAssertTrue(visibleFrame.contains(window.frame))
    }
}

