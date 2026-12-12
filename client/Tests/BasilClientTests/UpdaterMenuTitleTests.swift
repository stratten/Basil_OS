import XCTest
@testable import BasilClient

/// Sparkle grays the "Check for Updates" item out while a check or download runs, so the title has to say what is happening.
final class UpdaterMenuTitleTests: XCTestCase {
    func testAnIdleUpdaterOffersTheCheck() {
        XCTAssertEqual(UpdaterMenuTitle.title(canCheckForUpdates: true), "Check for Updates...")
    }

    func testARunningCheckSaysSoInsteadOfShowingAPlainGrayedOutItem() {
        XCTAssertEqual(UpdaterMenuTitle.title(canCheckForUpdates: false), "Checking for Updates...")
    }
}
