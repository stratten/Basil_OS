import AppKit
import ApplicationServices
import AVFoundation
import Contacts
import CoreGraphics
import EventKit
import Foundation
import IOKit.hid
import IOKit.pwr_mgt

/// Real macOS system capability adapter: IOKit sleep assertions, frontmost app inspection,
/// installed `.app` enumeration, and live TCC permission queries.
public final class MacSystemAdapter: @unchecked Sendable {
    private var assertions: [String: IOPMAssertionID] = [:]
    private let lock = NSLock()

    public init() {}

    public func preventSleep(reason: String) -> String {
        lock.lock()
        defer { lock.unlock() }
        var assertionId: IOPMAssertionID = 0
        let status = IOPMAssertionCreateWithName(
            kIOPMAssertionTypeNoIdleSleep as CFString,
            IOPMAssertionLevel(kIOPMAssertionLevelOn),
            reason as CFString,
            &assertionId
        )
        let key = UUID().uuidString
        if status == kIOReturnSuccess {
            assertions[key] = assertionId
        }
        return key
    }

    public func allowSleep(assertionKey: String) {
        lock.lock()
        let raw = assertions.removeValue(forKey: assertionKey)
        lock.unlock()
        if let raw {
            IOPMAssertionRelease(raw)
        }
    }

    public func checkPermissions() -> [String: String] {
        let mic: String
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: mic = "granted"
        case .denied, .restricted: mic = "denied"
        case .notDetermined: mic = "not_determined"
        @unknown default: mic = "not_determined"
        }

        let screen = CGPreflightScreenCaptureAccess() ? "granted" : "not_determined"
        let accessibility = AXIsProcessTrusted() ? "granted" : "denied"

        let calendar: String
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess, .authorized: calendar = "granted"
        case .denied, .restricted: calendar = "denied"
        case .notDetermined, .writeOnly: calendar = "not_determined"
        @unknown default: calendar = "not_determined"
        }

        let contacts: String
        switch CNContactStore.authorizationStatus(for: .contacts) {
        case .authorized: contacts = "granted"
        case .denied, .restricted: contacts = "denied"
        case .notDetermined: contacts = "not_determined"
        @unknown default: contacts = "not_determined"
        }

        let appleEvents = appleEventsPermissionStatus()

        return [
            "microphone": mic,
            "screen_recording": screen,
            "accessibility": accessibility,
            "input_monitoring": inputMonitoringPermissionStatus(),
            "apple_events": appleEvents,
            "automation": appleEvents,
            "calendar": calendar,
            "contacts": contacts,
            "system_audio": screen,
        ]
    }

    /// Input Monitoring is the `kTCCServiceListenEvent` grant a CGEventTap needs.
    private func inputMonitoringPermissionStatus() -> String {
        switch IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) {
        case kIOHIDAccessTypeGranted: return "granted"
        case kIOHIDAccessTypeDenied: return "denied"
        default: return "not_determined"
        }
    }

    /// Same probe as `SetupPermissionsStatusEvaluator.appleEventsPermissionStatus`: -1743 means the person refused automation of System Events.
    private func appleEventsPermissionStatus() -> String {
        var error: NSDictionary?
        guard let appleScript = NSAppleScript(source: "tell application \"System Events\" to return true") else {
            return "unknown"
        }
        let result = appleScript.executeAndReturnError(&error)
        if let number = error?[NSAppleScript.errorNumber] as? Int, number == -1743 {
            return "denied"
        }
        if error == nil && result.booleanValue {
            return "granted"
        }
        return "not_determined"
    }

    /// Port of `performPermissionsApplicationRequest`. `completion` runs once the system prompt (if any) has been answered or the pane has been opened.
    public func requestPermission(permission: String, completion: @escaping @Sendable () -> Void) -> Bool {
        switch permission {
        case "microphone":
            AVCaptureDevice.requestAccess(for: .audio) { _ in completion() }
        case "accessibility":
            // The literal value of `kAXTrustedCheckOptionPrompt`, which Swift 6 rejects as global mutable state.
            let options = ["AXTrustedCheckOptionPrompt": true]
            _ = AXIsProcessTrustedWithOptions(options as CFDictionary)
            completion()
        case "input_monitoring":
            openPermissionSettings(permission: "input_monitoring")
            completion()
        case "screen_recording":
            _ = CGRequestScreenCaptureAccess()
            completion()
        case "apple_events":
            var error: NSDictionary?
            NSAppleScript(source: "tell application \"System Events\" to launch")?.executeAndReturnError(&error)
            completion()
        case "calendar":
            if #available(macOS 14.0, *) {
                EKEventStore().requestFullAccessToEvents { _, _ in completion() }
            } else {
                EKEventStore().requestAccess(to: .event) { _, _ in completion() }
            }
        case "contacts":
            CNContactStore().requestAccess(for: .contacts) { _, _ in completion() }
        default:
            return false
        }
        return true
    }

    public func openPermissionSettings(permission: String) {
        let urlString: String
        switch permission {
        case "microphone":
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        case "screen_recording", "system_audio":
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        case "accessibility":
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        case "calendar":
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars"
        case "contacts":
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts"
        case "input_monitoring":
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"
        case "apple_events", "automation":
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
        default:
            urlString = "x-apple.systempreferences:com.apple.preference.security?Privacy"
        }
        if let url = URL(string: urlString) {
            NSWorkspace.shared.open(url)
        }
    }

    public func getFrontmostApp() -> [String: Any] {
        RunLoop.current.run(mode: .default, before: Date())
        guard let app = NSWorkspace.shared.frontmostApplication else {
            return ["appId": "", "appName": "", "pid": 0, "windowTitle": ""]
        }
        let pid = app.processIdentifier
        let windowTitle = readFrontmostWindowTitle(pid: pid) ?? ""
        return [
            "appId": app.bundleIdentifier ?? "",
            "appName": app.localizedName ?? "",
            "pid": Int(pid),
            "windowTitle": windowTitle,
        ]
    }

    public func listInstalledApps() -> [[String: Any]] {
        let fm = FileManager.default
        let roots = [
            URL(fileURLWithPath: "/Applications", isDirectory: true),
            fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true),
        ]
        var seen = Set<String>()
        var results: [[String: Any]] = []
        for root in roots {
            guard let items = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else {
                continue
            }
            for url in items where url.pathExtension == "app" {
                let bundle = Bundle(url: url)
                let id = bundle?.bundleIdentifier ?? url.deletingPathExtension().lastPathComponent
                if seen.contains(id) { continue }
                seen.insert(id)
                let name = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
                    ?? (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String)
                    ?? url.deletingPathExtension().lastPathComponent
                results.append([
                    "id": id,
                    "name": name,
                    "executablePath": url.path,
                ])
            }
        }
        return results.sorted { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
    }

    private func readFrontmostWindowTitle(pid: pid_t) -> String? {
        guard AXIsProcessTrusted() else { return nil }
        let appElement = AXUIElementCreateApplication(pid)
        var focusedWindow: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appElement, kAXFocusedWindowAttribute as CFString, &focusedWindow) == .success,
              let windowRef = focusedWindow else {
            return nil
        }
        var titleValue: CFTypeRef?
        guard AXUIElementCopyAttributeValue(windowRef as! AXUIElement, kAXTitleAttribute as CFString, &titleValue) == .success else {
            return nil
        }
        return titleValue as? String
    }
}
