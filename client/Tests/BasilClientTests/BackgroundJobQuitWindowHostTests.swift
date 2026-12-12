import AppKit
import XCTest
@testable import BasilClient

@MainActor
final class BackgroundJobQuitWindowHostTests: XCTestCase {
    /// Shows the window the way the quit gate does. In a test the bundled page is not present, so the host backs out and closes the window at once; the window object is still there to inspect.
    private func showWindow() throws -> (host: BackgroundJobQuitWindowHost, window: NSWindow) {
        let host = BackgroundJobQuitWindowHost()
        host.show()
        let window = try XCTUnwrap(host.window)
        addTeardownBlock { window.close() }
        return (host, window)
    }

    func testTheWindowIsCustomChromeLikeEveryOtherWebWindowAndNotAPlainTitledWindow() throws {
        let (_, window) = try showWindow()

        XCTAssertTrue(window is CustomBorderlessWindow)
        XCTAssertFalse(window.styleMask.contains(.titled), "the page draws the header, so there is no system title bar")
        XCTAssertTrue(window.styleMask.contains(.borderless))
        XCTAssertTrue(window.styleMask.contains(.resizable))
        XCTAssertFalse(window.isOpaque, "the page draws the rounded frame, so the window must be transparent")
        XCTAssertEqual(window.backgroundColor, .clear)
        XCTAssertFalse(window.hasShadow)
        XCTAssertEqual(window.title, "Quit Basil")
        XCTAssertFalse(window.isReleasedWhenClosed)
    }

    func testTheWindowSitsInTheAlertTierSoNoTaskWindowCoversTheQuestion() throws {
        let (_, window) = try showWindow()

        XCTAssertEqual(window.level, BasilWindowTier.alert.level)
        XCTAssertGreaterThan(window.level.rawValue, BasilWindowTier.workspace.level.rawValue)
    }

    func testAPageIsTheWindowContentWithADragStripOverItsHeader() throws {
        let (_, window) = try showWindow()

        let content = try XCTUnwrap(window.contentView)
        XCTAssertTrue(content is FirstClickWebView)
        let strip = try XCTUnwrap(
            content.subviews.compactMap { $0 as? WindowDragAreaView }.first,
            "the header must drag the window"
        )
        // A constant height constraint is held by the view it constrains.
        let heights = strip.constraints.filter { $0.firstAttribute == .height }
        XCTAssertEqual(heights.first?.constant, WebKitWindowChromeAppearance.frameInset + 44)
    }

    func testTheWindowCanBeResizedButNotMadeSmallerThanItsRows() throws {
        let (_, window) = try showWindow()

        XCTAssertGreaterThanOrEqual(window.contentMinSize.width, 400)
        XCTAssertGreaterThanOrEqual(window.contentMinSize.height, 300)
    }

    func testClosingTheWindowBacksOutOfQuittingExactlyOnce() {
        let host = BackgroundJobQuitWindowHost()
        var results: [Bool] = []
        host.onFinished = { results.append($0) }

        host.show()
        host.window?.close()

        XCTAssertEqual(results, [false])
    }
}
