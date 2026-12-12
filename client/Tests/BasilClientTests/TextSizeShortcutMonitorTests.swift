import AppKit
import XCTest
@testable import BasilClient

final class TextSizeShortcutResolutionTests: XCTestCase {
    func testCommandEqualsAndCommandPlusEnlarge() {
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "=", modifierFlags: [.command]), .larger)
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "+", modifierFlags: [.command, .shift]), .larger)
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "=", modifierFlags: [.command, .shift]), .larger)
    }

    func testCommandMinusShrinks() {
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "-", modifierFlags: [.command]), .smaller)
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "_", modifierFlags: [.command, .shift]), .smaller)
    }

    func testCommandZeroResetsButCommandShiftZeroDoesNot() {
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "0", modifierFlags: [.command]), .reset)
        XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: "0", modifierFlags: [.command, .shift]))
    }

    func testOptionAndControlNeverQualify() {
        for key in ["=", "+", "-", "_", "0"] {
            XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: key, modifierFlags: [.command, .option]), key)
            XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: key, modifierFlags: [.command, .control]), key)
        }
    }

    func testWithoutCommandNothingQualifies() {
        for key in ["=", "+", "-", "0"] {
            XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: key, modifierFlags: []), key)
            XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: key, modifierFlags: [.shift]), key)
        }
    }

    func testOtherKeysAndMissingCharactersDoNotQualify() {
        XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: "a", modifierFlags: [.command]))
        XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: "", modifierFlags: [.command]))
        XCTAssertNil(TextSizeShortcut.resolve(charactersIgnoringModifiers: nil, modifierFlags: [.command]))
    }

    func testCapsLockAndFunctionFlagsAreIgnored() {
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "=", modifierFlags: [.command, .capsLock]), .larger)
        XCTAssertEqual(TextSizeShortcut.resolve(charactersIgnoringModifiers: "0", modifierFlags: [.command, .numericPad]), .reset)
    }

    func testTargetsWalkTheOfferedSteps() {
        XCTAssertEqual(TextSizeShortcut.larger.target(from: 1.0), 1.1)
        XCTAssertEqual(TextSizeShortcut.larger.target(from: 1.4), 1.4)
        XCTAssertEqual(TextSizeShortcut.smaller.target(from: 1.0), 0.9)
        XCTAssertEqual(TextSizeShortcut.smaller.target(from: 0.9), 0.9)
        XCTAssertEqual(TextSizeShortcut.reset.target(from: 1.25), 1.0)
    }
}

@MainActor
final class TextSizeShortcutMonitorTests: XCTestCase {
    private struct SaveFailure: Error {}

    @MainActor
    private final class Harness {
        var settings: AppearanceSettings?
        var applied: [Double] = []
        var persisted: [Double] = []
        var draftConsumes = false
        var draftShortcuts: [TextSizeShortcut] = []
        var failSaves = false
        var loadResult: AppearanceSettings?
        var loadCalls = 0
        var monitor: TextSizeShortcutMonitor!

        init(startingScale: Double = 1.0, loaded: Bool = true, saveDelayNanoseconds: UInt64 = 20_000_000) {
            if loaded {
                var initial = AppearanceSettings()
                initial.textScale = startingScale
                settings = initial
            }
            monitor = TextSizeShortcutMonitor(
                currentSettings: { [unowned self] in self.settings },
                applySettings: { [unowned self] updated in
                    self.settings = updated
                    self.applied.append(updated.textScale)
                },
                persistSettings: { [unowned self] saved in
                    self.persisted.append(saved.textScale)
                    if self.failSaves { throw SaveFailure() }
                },
                applyToUnsavedDraft: { [unowned self] shortcut in
                    self.draftShortcuts.append(shortcut)
                    return self.draftConsumes
                },
                loadSettings: { [unowned self] in
                    self.loadCalls += 1
                    return self.loadResult
                },
                saveDelayNanoseconds: saveDelayNanoseconds
            )
        }
    }

    func testAPressAppliesTheNewSizeImmediatelyAndSavesItOnce() async {
        let harness = Harness()

        XCTAssertTrue(harness.monitor.handle(.larger))
        XCTAssertEqual(harness.applied, [1.1])
        XCTAssertEqual(harness.persisted, [])

        await harness.monitor.waitForPendingSave()
        XCTAssertEqual(harness.persisted, [1.1])
    }

    func testABurstOfPressesSavesOnlyTheFinalSize() async {
        let harness = Harness()

        harness.monitor.handle(.larger)
        harness.monitor.handle(.larger)
        harness.monitor.handle(.larger)
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.applied, [1.1, 1.25, 1.4])
        XCTAssertEqual(harness.persisted, [1.4])
    }

    func testConsecutivePressesAccumulateFromTheLatestAppliedSize() async {
        let harness = Harness(startingScale: 1.25)

        harness.monitor.handle(.smaller)
        harness.monitor.handle(.smaller)
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.settings?.textScale, 1.0)
        XCTAssertEqual(harness.persisted, [1.0])
    }

    func testResetReturnsToOneHundredPercent() async {
        let harness = Harness(startingScale: 1.4)

        XCTAssertTrue(harness.monitor.handle(.reset))
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.applied, [1.0])
        XCTAssertEqual(harness.persisted, [1.0])
    }

    func testAtTheLimitsThePressIsConsumedWithoutApplyingOrSaving() async {
        let largest = Harness(startingScale: 1.4)
        XCTAssertTrue(largest.monitor.handle(.larger))
        await largest.monitor.waitForPendingSave()
        XCTAssertEqual(largest.applied, [])
        XCTAssertEqual(largest.persisted, [])

        let atDefault = Harness(startingScale: 1.0)
        XCTAssertTrue(atDefault.monitor.handle(.reset))
        await atDefault.monitor.waitForPendingSave()
        XCTAssertEqual(atDefault.applied, [])
        XCTAssertEqual(atDefault.persisted, [])
    }

    func testAnUnsavedSettingsDraftTakesThePressInsteadOfTheSavedSettings() async {
        let harness = Harness()
        harness.draftConsumes = true

        XCTAssertTrue(harness.monitor.handle(.larger))
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.draftShortcuts, [.larger])
        XCTAssertEqual(harness.applied, [])
        XCTAssertEqual(harness.persisted, [])
        XCTAssertEqual(harness.settings?.textScale, 1.0)
    }

    func testAPressFallsBackToTheSavedSettingsWhenThereIsNoDraft() async {
        let harness = Harness()

        XCTAssertTrue(harness.monitor.handle(.larger))
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.draftShortcuts, [.larger])
        XCTAssertEqual(harness.applied, [1.1])
        XCTAssertEqual(harness.persisted, [1.1])
    }

    func testAPressBeforeTheSettingsAreLoadedIsKeptAndAppliedOnceTheyLoad() async {
        let harness = Harness(loaded: false)
        var saved = AppearanceSettings()
        saved.textScale = 1.1
        saved.preferredFont = "Menlo"
        harness.loadResult = saved

        XCTAssertTrue(harness.monitor.handle(.larger))
        XCTAssertEqual(harness.applied, [])

        await harness.monitor.waitForPendingLoad()
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.loadCalls, 1)
        XCTAssertEqual(harness.applied, [1.1, 1.25], "The loaded settings are cached first, then the press moves one step from the saved size")
        XCTAssertEqual(harness.settings?.preferredFont, "Menlo", "The person's saved settings are kept, not replaced by defaults")
        XCTAssertEqual(harness.persisted, [1.25])
    }

    func testSeveralPressesBeforeTheSettingsLoadShareOneLoadAndApplyInOrder() async {
        let harness = Harness(loaded: false)
        harness.loadResult = AppearanceSettings()

        XCTAssertTrue(harness.monitor.handle(.larger))
        XCTAssertTrue(harness.monitor.handle(.larger))
        XCTAssertTrue(harness.monitor.handle(.smaller))
        await harness.monitor.waitForPendingLoad()
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.loadCalls, 1)
        XCTAssertEqual(harness.settings?.textScale, 1.1)
        XCTAssertEqual(harness.persisted, [1.1])
    }

    func testAFailedLoadDropsTheQueuedPressAndNeverCachesOrSavesDefaults() async {
        let harness = Harness(loaded: false)
        harness.loadResult = nil

        XCTAssertTrue(harness.monitor.handle(.larger))
        await harness.monitor.waitForPendingLoad()
        await harness.monitor.waitForPendingSave()

        XCTAssertNil(harness.settings)
        XCTAssertEqual(harness.applied, [])
        XCTAssertEqual(harness.persisted, [])

        harness.loadResult = AppearanceSettings()
        XCTAssertTrue(harness.monitor.handle(.larger))
        await harness.monitor.waitForPendingLoad()
        await harness.monitor.waitForPendingSave()
        XCTAssertEqual(harness.loadCalls, 2, "A later press tries the load again")
        XCTAssertEqual(harness.persisted, [1.1])
    }

    func testSettingsCachedByStartupWhileTheLoadWaitsAreNotOverwritten() async {
        let harness = Harness(loaded: false)
        var fromDisk = AppearanceSettings()
        fromDisk.textScale = 1.4
        harness.loadResult = fromDisk

        XCTAssertTrue(harness.monitor.handle(.smaller))
        var cachedByStartup = AppearanceSettings()
        cachedByStartup.textScale = 1.25
        harness.settings = cachedByStartup
        await harness.monitor.waitForPendingLoad()
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.applied, [1.1], "The press steps from what startup cached, and the load result is not cached over it")
    }

    func testAFailedSaveKeepsTheAppliedSizeAndAllowsTheNextPress() async {
        let harness = Harness()
        harness.failSaves = true

        harness.monitor.handle(.larger)
        await harness.monitor.waitForPendingSave()
        XCTAssertEqual(harness.settings?.textScale, 1.1)
        XCTAssertEqual(harness.persisted, [1.1])

        harness.failSaves = false
        harness.monitor.handle(.larger)
        await harness.monitor.waitForPendingSave()
        XCTAssertEqual(harness.persisted, [1.1, 1.25])
    }

    func testOtherAppearanceSettingsAreCarriedUnchangedIntoTheSave() async {
        let harness = Harness()
        harness.settings?.preferredFont = "Menlo"

        harness.monitor.handle(.larger)
        await harness.monitor.waitForPendingSave()

        XCTAssertEqual(harness.settings?.preferredFont, "Menlo")
    }

    func testAnUnmarkedResponderIsNotComposingText() {
        XCTAssertFalse(TextSizeShortcutMonitor.isComposingText(in: nil))
        XCTAssertFalse(TextSizeShortcutMonitor.isComposingText(in: NSResponder()))
    }

    func testTheSameKeyEventDeliveredAgainIsAReplayAndOnlyTheFirstDeliveryCounts() {
        let harness = Harness()
        XCTAssertTrue(harness.monitor.registerPress(timestamp: 36681.791642416, keyCode: 24))
        XCTAssertFalse(harness.monitor.registerPress(timestamp: 36681.791642416, keyCode: 24))
        XCTAssertFalse(harness.monitor.registerPress(timestamp: 36681.791642416, keyCode: 24))
    }

    func testADifferentTimestampOrKeyCodeIsANewPress() {
        let harness = Harness()
        XCTAssertTrue(harness.monitor.registerPress(timestamp: 10.0, keyCode: 24))
        XCTAssertTrue(harness.monitor.registerPress(timestamp: 10.5, keyCode: 24))
        XCTAssertTrue(harness.monitor.registerPress(timestamp: 10.0, keyCode: 27))
    }

    func testAPressOlderThanTheMemoryIsForgottenSoTheMemoryStaysBounded() {
        let harness = Harness()
        XCTAssertTrue(harness.monitor.registerPress(timestamp: 1.0, keyCode: 24))
        for index in 0..<TextSizeShortcutMonitor.recentPressCapacity {
            XCTAssertTrue(harness.monitor.registerPress(timestamp: 100.0 + Double(index), keyCode: 24))
        }
        XCTAssertTrue(harness.monitor.registerPress(timestamp: 1.0, keyCode: 24), "the oldest press fell out of the bounded memory")
    }
}
