import Foundation

/// Read-only copy of the macOS keyboard shortcut preferences the hotkey conflict checks use, the same values `SystemShortcutConflictDetector.readSystemState` and `HotkeyConflictEvaluator.readSystemState` read in the Swift host.
public enum ShortcutPreferences {
    private static let siriShortcutKeys = ["KeyboardShortcutSAE", "KeyboardShortcutPreSAE"]

    public static func currentState() -> [String: Any] {
        var state: [String: Any] = [
            "functionKeysAreStandard": (CFPreferencesCopyAppValue("com.apple.keyboard.fnState" as CFString, kCFPreferencesAnyApplication) as? NSNumber)?.boolValue ?? false,
            "macOSMajorVersion": ProcessInfo.processInfo.operatingSystemVersion.majorVersion,
        ]
        if let symbolic = CFPreferencesCopyAppValue("AppleSymbolicHotKeys" as CFString, "com.apple.symbolichotkeys" as CFString) as? [String: Any] {
            state["symbolicHotKeys"] = jsonSafe(symbolic)
        }
        var siri: [String: Any] = [:]
        for key in siriShortcutKeys {
            if let value = CFPreferencesCopyAppValue(key as CFString, "com.apple.Siri" as CFString) {
                siri[key] = jsonSafe(value)
            }
        }
        if let assistantEnabled = CFPreferencesCopyAppValue("Assistant Enabled" as CFString, "com.apple.assistant.support" as CFString) {
            siri["AssistantEnabled"] = jsonSafe(assistantEnabled)
        }
        if !siri.isEmpty {
            state["siriPreferences"] = siri
        }
        return state
    }

    /// Property-list values as JSON values. Booleans stay booleans so the host can tell them from numbers; data and dates, which no check reads, are dropped.
    static func jsonSafe(_ value: Any) -> Any {
        if let number = value as? NSNumber {
            return CFGetTypeID(number) == CFBooleanGetTypeID() ? number.boolValue as Any : number
        }
        if let string = value as? String { return string }
        if let array = value as? [Any] { return array.map(jsonSafe) }
        if let dictionary = value as? [String: Any] { return dictionary.mapValues(jsonSafe) }
        return NSNull()
    }
}
