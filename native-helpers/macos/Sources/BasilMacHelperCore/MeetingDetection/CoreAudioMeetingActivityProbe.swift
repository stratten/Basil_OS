import Foundation
import AppKit
import AudioToolbox

/// macOS implementation of `MeetingActivityProbing`.
///
/// Stateless and cheap: per probe it reads the CoreAudio process list and keeps
/// non-excluded processes whose `IsRunningInput` and `IsRunningOutput` are both
/// true. No audio tap is created, so there is no capture permission prompt and
/// the call is fast enough for a tight detection loop. Calendar context is
/// delegated to an optional `MeetingCalendarProviding`.
@available(macOS 14.0, *)
final class CoreAudioMeetingActivityProbe: MeetingActivityProbing {

    private let calendarProvider: MeetingCalendarProviding?
    /// The host app's bundle identifier; the helper's own `Bundle.main` is not Basil's.
    private let ownBundleIdentifier: String?

    init(calendarProvider: MeetingCalendarProviding? = nil, ownBundleIdentifier: String? = nil) {
        self.calendarProvider = calendarProvider
        self.ownBundleIdentifier = ownBundleIdentifier
    }

    /// System apps that hold the microphone and speakers open without being a call, so they match the call signature. System Settings does it on its Sound pane, for the input level meter and the alert sounds. They are excluded on every probe, whatever the saved list says, so an install that saved its list before they were added to the defaults is covered too.
    static let alwaysExcludedBundleIDs: Set<String> = ["com.apple.systempreferences"]

    /// The saved exclusions, Basil itself, and the system apps that are never a call.
    static func effectiveExcludedBundleIDs(saved: [String], ownBundleIdentifier: String?) -> Set<String> {
        var excluded = Set(saved).union(alwaysExcludedBundleIDs)
        if let ownBundleIdentifier {
            excluded.insert(AudioAppNameResolver.parentBundleID(from: ownBundleIdentifier))
        }
        return excluded
    }

    func probe(excludedBundleIDs: [String]) async -> MeetingProbeResult {
        let excluded = Self.effectiveExcludedBundleIDs(saved: excludedBundleIDs, ownBundleIdentifier: ownBundleIdentifier ?? Bundle.main.bundleIdentifier)
        var activeApps: [DetectedMeetingApp] = []

        if let objectIDs = try? AudioObjectID.readProcessList() {
            for objectID in objectIDs {
                let pid: pid_t = (try? objectID.read(kAudioProcessPropertyPID, defaultValue: pid_t(-1))) ?? -1
                let rawBundleID = objectID.readProcessBundleID()
                    ?? NSRunningApplication(processIdentifier: pid)?.bundleIdentifier
                guard let rawBundleID else { continue }

                let bundleID = AudioAppNameResolver.parentBundleID(from: rawBundleID)
                guard !excluded.contains(bundleID) else { continue }
                guard objectID.readProcessIsRunningInput(),
                      objectID.readProcessIsRunningOutput() else { continue }

                let name = AudioAppNameResolver.displayName(forBundleID: bundleID, bundleURL: nil, pid: pid)
                let rawWindowTitle = Self.onScreenWindowTitle(forPID: pid)
                let windowTitle = MeetingWindowTitleCleaner.cleanedTitle(rawWindowTitle: rawWindowTitle, appName: name)
                activeApps.append(DetectedMeetingApp(name: name, bundleID: bundleID, pid: pid, windowTitle: windowTitle))
            }
        }

        let calendarEvent = await calendarProvider?.currentEvent()

        return MeetingProbeResult(activeMeetingApps: activeApps, currentCalendarEvent: calendarEvent)
    }

    /// First on-screen window title owned by `pid`. Mirrors the same
    /// `CGWindowListCopyWindowInfo` + `kCGWindowOwnerPID`/`kCGWindowName`
    /// lookup `TranscriptionWidgetViewModel.getActiveApplicationInfo()` uses
    /// for the frontmost app, generalized to an arbitrary pid since the
    /// meeting-detected app is not always frontmost. Reading another
    /// process's `kCGWindowName` requires Screen Recording permission
    /// (already required elsewhere in this app for window capture); when
    /// that permission is absent this simply returns `nil` and detection
    /// falls back to today's app-name-only behavior with no crash or
    /// regression.
    private static func onScreenWindowTitle(forPID pid: pid_t) -> String? {
        let options = CGWindowListOption(arrayLiteral: .optionOnScreenOnly, .excludeDesktopElements)
        guard let windowsListInfo = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        for windowInfo in windowsListInfo {
            if let windowPID = windowInfo[kCGWindowOwnerPID as String] as? Int,
               windowPID == Int(pid),
               let title = windowInfo[kCGWindowName as String] as? String,
               !title.isEmpty {
                return title
            }
        }
        return nil
    }
}
