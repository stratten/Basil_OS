import XCTest
@testable import BasilClient

@available(macOS 14.0, *)
final class CoreAudioMeetingProbeExclusionTests: XCTestCase {
    func testSystemSettingsIsExcludedEvenWhenTheSavedListPredatesIt() {
        let excluded = CoreAudioMeetingActivityProbe.effectiveExcludedBundleIDs(saved: ["com.stratten.basil"], ownBundleIdentifier: nil)
        XCTAssertTrue(excluded.contains("com.apple.systempreferences"))
    }

    func testAnEmptySavedListStillExcludesSystemSettings() {
        let excluded = CoreAudioMeetingActivityProbe.effectiveExcludedBundleIDs(saved: [], ownBundleIdentifier: nil)
        XCTAssertEqual(excluded, ["com.apple.systempreferences"])
    }

    func testTheSavedListAndBasilItselfAreKept() {
        let excluded = CoreAudioMeetingActivityProbe.effectiveExcludedBundleIDs(
            saved: ["com.timpler.screenstudio"],
            ownBundleIdentifier: "com.stratten.basil.helper"
        )
        XCTAssertTrue(excluded.contains("com.timpler.screenstudio"))
        XCTAssertTrue(excluded.contains("com.stratten.basil"))
        XCTAssertTrue(excluded.contains("com.apple.systempreferences"))
    }

    func testACallAppIsNotExcluded() {
        let excluded = CoreAudioMeetingActivityProbe.effectiveExcludedBundleIDs(saved: [], ownBundleIdentifier: "com.stratten.basil")
        XCTAssertFalse(excluded.contains("us.zoom.xos"))
        XCTAssertFalse(excluded.contains("com.apple.FaceTime"))
    }
}
