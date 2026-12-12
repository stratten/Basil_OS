import AppKit
import XCTest
@testable import BasilClient

@MainActor
final class NSWindowFloatingWidgetTests: XCTestCase {
    // The windows are never ordered front, so they are not closed: closing a window that keeps the AppKit default
    // `isReleasedWhenClosed = true` under ARC double-releases it, which is the hazard these tests also document.
    private let widgetStyleMask: NSWindow.StyleMask = [.borderless, .resizable, .miniaturizable]

    private func makeWindow() -> CustomBorderlessWindow {
        CustomBorderlessWindow(
            contentRect: NSRect(x: 0, y: 0, width: 300, height: 200),
            styleMask: widgetStyleMask,
            backing: .buffered,
            defer: false
        )
    }

    private func makePanel() -> ClosableBorderlessPanel {
        ClosableBorderlessPanel(
            contentRect: NSRect(x: 0, y: 0, width: 300, height: 200),
            styleMask: widgetStyleMask,
            backing: .buffered,
            defer: false
        )
    }

    func testAppKitDefaultsTheHelperReliesOn() {
        let window = makeWindow()
        XCTAssertFalse(window.hidesOnDeactivate)
        XCTAssertEqual(window.alphaValue, 1.0)
        XCTAssertTrue(window.isReleasedWhenClosed)
    }

    func testAppliesSharedBlockWithoutOptionalPieces() {
        let window = makeWindow()
        let originalTitle = window.title
        let originalShadow = window.hasShadow
        let originalOpaque = window.isOpaque
        let originalBackground = window.backgroundColor

        window.configureFloatingWidget()

        XCTAssertEqual(window.level, .floating)
        XCTAssertEqual(window.collectionBehavior, [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle])
        XCTAssertFalse(window.hidesOnDeactivate)
        XCTAssertTrue(window.isMovableByWindowBackground)
        XCTAssertEqual(window.title, originalTitle)
        XCTAssertTrue(window.isReleasedWhenClosed, "A nil releasedWhenClosed must leave the AppKit default untouched.")
        XCTAssertEqual(window.hasShadow, originalShadow)
        XCTAssertEqual(window.isOpaque, originalOpaque)
        XCTAssertEqual(window.backgroundColor, originalBackground)
    }

    func testTitleAndReleasedWhenClosedAreAssignedWhenProvided() {
        let window = makeWindow()

        window.configureFloatingWidget(title: "Conversation", releasedWhenClosed: false)

        XCTAssertEqual(window.title, "Conversation")
        XCTAssertFalse(window.isReleasedWhenClosed)
    }

    func testStationaryIsAddedOnlyWhenRequested() {
        let plain = makeWindow()
        let stationary = makeWindow()

        plain.configureFloatingWidget()
        stationary.configureFloatingWidget(includesStationary: true)

        XCTAssertFalse(plain.collectionBehavior.contains(.stationary))
        XCTAssertEqual(
            stationary.collectionBehavior,
            [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        )
    }

    func testClearWithoutShadowSetsTheTransparentTriple() {
        let window = makeWindow()

        window.configureFloatingWidget(transparency: .clearWithoutShadow)

        XCTAssertFalse(window.hasShadow)
        XCTAssertFalse(window.isOpaque)
        XCTAssertEqual(window.backgroundColor, .clear)
    }

    func testWorksOnClosablePanelWithoutChangingPanelOnlyProperties() {
        let panel = makePanel()
        let originalFloatingPanel = panel.isFloatingPanel
        let originalWorksWhenModal = panel.worksWhenModal

        panel.configureFloatingWidget(title: "Meeting Analysis", transparency: .clearWithoutShadow)
        panel.isFloatingPanel = true

        XCTAssertEqual(panel.title, "Meeting Analysis")
        XCTAssertEqual(panel.level, .floating)
        XCTAssertFalse(panel.hidesOnDeactivate)
        XCTAssertFalse(originalFloatingPanel)
        XCTAssertTrue(panel.isFloatingPanel)
        XCTAssertEqual(panel.worksWhenModal, originalWorksWhenModal)
    }

    func testPanelMatchesTheLegacyInlinePropertyOrder() {
        let legacy = makePanel()
        let shared = makePanel()

        legacy.title = "Meeting Assistant"
        legacy.level = .floating
        legacy.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        legacy.isFloatingPanel = true
        legacy.hidesOnDeactivate = false
        legacy.becomesKeyOnlyIfNeeded = false
        legacy.worksWhenModal = true
        legacy.hasShadow = false
        legacy.isOpaque = false
        legacy.backgroundColor = NSColor.clear
        legacy.isMovableByWindowBackground = true

        shared.configureFloatingWidget(title: "Meeting Assistant", transparency: .clearWithoutShadow)
        shared.isFloatingPanel = true
        shared.becomesKeyOnlyIfNeeded = false
        shared.worksWhenModal = true

        XCTAssertEqual(shared.title, legacy.title)
        XCTAssertEqual(shared.level, legacy.level)
        XCTAssertEqual(shared.collectionBehavior, legacy.collectionBehavior)
        XCTAssertEqual(shared.isFloatingPanel, legacy.isFloatingPanel)
        XCTAssertEqual(shared.hidesOnDeactivate, legacy.hidesOnDeactivate)
        XCTAssertEqual(shared.becomesKeyOnlyIfNeeded, legacy.becomesKeyOnlyIfNeeded)
        XCTAssertEqual(shared.worksWhenModal, legacy.worksWhenModal)
        XCTAssertEqual(shared.hasShadow, legacy.hasShadow)
        XCTAssertEqual(shared.isOpaque, legacy.isOpaque)
        XCTAssertEqual(shared.backgroundColor, legacy.backgroundColor)
        XCTAssertEqual(shared.isMovableByWindowBackground, legacy.isMovableByWindowBackground)
        XCTAssertEqual(shared.isReleasedWhenClosed, legacy.isReleasedWhenClosed)
    }

    func testTiersStackAlertAboveGlanceableAboveWorkspaceAndTheAlertStaysBelowFileDialogs() {
        XCTAssertEqual(BasilWindowTier.workspace.level, .floating)
        XCTAssertGreaterThan(BasilWindowTier.glanceable.level, BasilWindowTier.workspace.level)
        XCTAssertGreaterThan(BasilWindowTier.alert.level, BasilWindowTier.glanceable.level)
        XCTAssertLessThan(BasilWindowTier.alert.level, .modalPanel, "A file dialog is raised to .modalPanel and must never be hidden by the meeting alert.")
        XCTAssertEqual(BasilWindowTier.glanceable.level.rawValue, NSWindow.Level.floating.rawValue + 2)
        XCTAssertEqual(BasilWindowTier.alert.level.rawValue, NSWindow.Level.modalPanel.rawValue - 1)
    }

    func testConfigureFloatingWidgetDefaultsToTheWorkspaceTierAndAcceptsAnother() {
        let defaulted = makeWindow()
        let glanceable = makeWindow()

        defaulted.configureFloatingWidget()
        glanceable.configureFloatingWidget(tier: .glanceable)

        XCTAssertEqual(defaulted.level, BasilWindowTier.workspace.level)
        XCTAssertEqual(glanceable.level, BasilWindowTier.glanceable.level)
    }

    func testMiniPanelKeepsItsTierAfterAppKitResetsTheLevelForAFloatingPanel() {
        let defaulted = makePanel()
        let alert = makePanel()
        let glanceable = makePanel()

        defaulted.configureMiniPanel(title: "Resume Setup")
        alert.configureMiniPanel(title: "Meeting/Call Detected", transparency: .clearWithoutShadow, tier: .alert)
        glanceable.configureMiniPanel(title: "Transcription", tier: .glanceable)

        XCTAssertTrue(alert.isFloatingPanel)
        XCTAssertEqual(defaulted.level, BasilWindowTier.workspace.level)
        XCTAssertEqual(alert.level, BasilWindowTier.alert.level)
        XCTAssertEqual(glanceable.level, BasilWindowTier.glanceable.level)
    }

    func testAFloatingWindowFollowsEveryDesktopUntilItIsPinned() {
        let window = makeWindow()
        window.configureFloatingWidget(title: "Agent Task")

        XCTAssertTrue(window.collectionBehavior.contains(.canJoinAllSpaces))
        XCTAssertEqual(window.level, .floating)
    }

    func testPinningLeavesAllDesktopsAndBecomesANormalWindowAndUnpinningRestoresTheOriginalBehavior() {
        XCTAssertEqual(BasilWindowTier.pinned.level, .normal)
        XCTAssertLessThan(BasilWindowTier.pinned.level, BasilWindowTier.workspace.level)

        let window = makeWindow()
        window.configureFloatingWidget(title: "Agent Task")
        let floatingBehavior = window.collectionBehavior

        window.applyDesktopPin(true)
        XCTAssertFalse(window.collectionBehavior.contains(.canJoinAllSpaces), "A pinned window must stay on its own desktop instead of following the person.")
        XCTAssertTrue(window.collectionBehavior.contains(.managed))
        XCTAssertTrue(window.collectionBehavior.contains(.fullScreenAuxiliary))
        XCTAssertTrue(window.collectionBehavior.contains(.ignoresCycle))
        XCTAssertEqual(window.level, .normal)
        XCTAssertFalse(window.hidesOnDeactivate, "A pinned window must stay visible when another app is active.")

        window.applyDesktopPin(false)
        XCTAssertEqual(window.collectionBehavior, floatingBehavior)
        XCTAssertEqual(window.level, .floating)
    }

    func testPinningTwiceInARowIsIdempotent() {
        let window = makeWindow()
        window.configureFloatingWidget()

        window.applyDesktopPin(true)
        let once = window.collectionBehavior
        window.applyDesktopPin(true)

        XCTAssertEqual(window.collectionBehavior, once)
        XCTAssertEqual(window.level, .normal)
    }

    func testPinningKeepsTheStationaryBehaviorOfAMiniPanel() {
        let panel = makePanel()
        panel.configureMiniPanel(title: "Resume Setup")

        panel.applyDesktopPin(true)
        XCTAssertTrue(panel.collectionBehavior.contains(.stationary))
        panel.applyDesktopPin(false)
        XCTAssertTrue(panel.collectionBehavior.contains(.stationary))
        XCTAssertTrue(panel.collectionBehavior.contains(.canJoinAllSpaces))
    }

    func testApplyTierMovesAnExistingWindowWithoutTouchingItsOtherConfiguration() {
        let window = makeWindow()
        window.configureFloatingWidget(title: "Agent Task", transparency: .clearWithoutShadow)
        let behavior = window.collectionBehavior

        window.applyTier(.glanceable)
        XCTAssertEqual(window.level, BasilWindowTier.glanceable.level)

        window.applyTier(.workspace)
        XCTAssertEqual(window.level, BasilWindowTier.workspace.level)
        XCTAssertEqual(window.title, "Agent Task")
        XCTAssertEqual(window.collectionBehavior, behavior)
        XCTAssertFalse(window.hasShadow)
    }
}
