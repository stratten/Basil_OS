import Foundation
import Combine

/// User-selectable date display style, owned by backend `GeneralSettings.date_display_style`.
enum DateDisplayStyle: String, CaseIterable, Identifiable {
    case relative
    case absolute

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .relative: return "Relative"
        case .absolute: return "Absolute"
        }
    }
}

/// How a calendar date is written, owned by backend `GeneralSettings.date_format`. The raw values are the strings the web side's `DateFormatKind` uses.
enum DateFormatKind: String, CaseIterable, Identifiable {
    case system
    case monthDayYearText = "mdy_text"
    case dayMonthYearText = "dmy_text"
    case monthDayYearNumeric = "mdy_numeric"
    case dayMonthYearNumeric = "dmy_numeric"
    case yearMonthDayNumeric = "ymd_numeric"

    var id: String { rawValue }
}

/// How a time of day is written, owned by backend `GeneralSettings.time_format`. The raw values are the strings the web side's `TimeFormatKind` uses.
enum TimeFormatKind: String, CaseIterable, Identifiable {
    case system
    case twelveHour = "12h"
    case twentyFourHour = "24h"

    var id: String { rawValue }
}

/// The three date and time preferences. The native client never formats a date itself: it hands these to every web view, which formats with `web-components/shared/format/timestampDisplay.ts`, so one implementation decides how a timestamp reads everywhere.
struct DateDisplayPreferences: Equatable {
    var style: DateDisplayStyle = .relative
    var dateFormat: DateFormatKind = .system
    var timeFormat: TimeFormatKind = .system

    init(style: DateDisplayStyle = .relative, dateFormat: DateFormatKind = .system, timeFormat: TimeFormatKind = .system) {
        self.style = style
        self.dateFormat = dateFormat
        self.timeFormat = timeFormat
    }

    /// Builds the preferences from the backend's general settings; an unrecognized value falls back to its default so a newer backend can never break an older client.
    init(settings: GeneralSettings) {
        self.init(
            style: DateDisplayStyle(rawValue: settings.dateDisplayStyle) ?? .relative,
            dateFormat: DateFormatKind(rawValue: settings.dateFormat) ?? .system,
            timeFormat: TimeFormatKind(rawValue: settings.timeFormat) ?? .system
        )
    }

    /// The object a web view receives as `window.__basilDateDisplay` and as the argument of `window.__basilApplyDateDisplay`.
    var webPayload: [String: String] {
        ["style": style.rawValue, "dateFormat": dateFormat.rawValue, "timeFormat": timeFormat.rawValue]
    }

    /// JSON text of `webPayload`, with sorted keys so the output is stable.
    var webPayloadJSON: String {
        guard let data = try? JSONSerialization.data(withJSONObject: webPayload, options: [.sortedKeys]),
              let text = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return text
    }

    /// Source of the document-start user script that sets `window.__basilDateDisplay`, so a page's first render already uses the right formats. Later changes arrive through `DateDisplayBroadcaster`.
    var firstPaintScriptSource: String {
        "window.__basilDateDisplay=\(webPayloadJSON);"
    }

    /// Source of the call that pushes these preferences into a page that is already running. It does nothing in a page that does not use dates.
    var applyScriptSource: String {
        "if(window.__basilApplyDateDisplay){window.__basilApplyDateDisplay(\(webPayloadJSON));}else{window.__basilDateDisplay=\(webPayloadJSON);}"
    }
}

/// Shared, observable holder for the current date and time preferences.
///
/// It is an `ObservableObject` so the broadcaster and any native surface can react when the preference changes, while still allowing synchronous reads when a web view is created.
final class DateDisplayPreferenceStore: ObservableObject {
    static let shared = DateDisplayPreferenceStore()

    @Published var preferences = DateDisplayPreferences()

    private init() {}

    /// Update the preferences on the main thread (safe to call from any context).
    func update(_ newPreferences: DateDisplayPreferences) {
        if Thread.isMainThread {
            if preferences != newPreferences { preferences = newPreferences }
        } else {
            DispatchQueue.main.async {
                if self.preferences != newPreferences { self.preferences = newPreferences }
            }
        }
    }
}

/// Formatters shared across calls. Constructing an `ISO8601DateFormatter` or `DateFormatter` goes through ICU and costs far more than using one, and the meeting history bridge formats every visible row on the main thread each time it reconciles, so per-call construction visibly starves window animations. Each formatter is fully configured once and never mutated afterwards (a shared formatter must not have its `dateFormat` changed between calls), which makes `string(from:)` and `date(from:)` safe to call from any thread. Locale and time zone use the auto-updating variants so a change made while the app is running still takes effect, exactly as it did when a fresh formatter was built per call.
private enum SharedDateFormatters {
    static let internetDateTimeWithFractionalSeconds: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    static let internetDateTime: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    static let localMicroseconds = posixLocalFormatter("yyyy-MM-dd'T'HH:mm:ss.SSSSSS")
    static let localMilliseconds = posixLocalFormatter("yyyy-MM-dd'T'HH:mm:ss.SSS")
    static let localSeconds = posixLocalFormatter("yyyy-MM-dd'T'HH:mm:ss")
    static let localDateOnly = posixLocalFormatter("yyyy-MM-dd")

    static let utcMilliseconds = posixUTCFormatter("yyyy-MM-dd HH:mm:ss.SSS")
    static let utcSeconds = posixUTCFormatter("yyyy-MM-dd HH:mm:ss")

    /// Parses wall-clock text in the user's local timezone (matches the backend, which writes `datetime.now().isoformat()` as local time).
    private static func posixLocalFormatter(_ format: String) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .autoupdatingCurrent
        formatter.dateFormat = format
        return formatter
    }

    private static func posixUTCFormatter(_ format: String) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = format
        return formatter
    }
}

/// Timestamp parsing for the native client. Writing a timestamp for display is the web side's job (`web-components/shared/format/timestampDisplay.ts`), so a date reads the same on every surface.
enum DateFormattingUtils {
    /// Parses only timestamps that carry an explicit timezone (for example `Z` or `+00:00`), with or without fractional seconds. Returns nil for timezone-less text; `parseISO8601` adds the fallback formats on top of this.
    static func parseInternetDateTime(_ timestamp: String) -> Date? {
        if let date = SharedDateFormatters.internetDateTimeWithFractionalSeconds.date(from: timestamp) { return date }
        return SharedDateFormatters.internetDateTime.date(from: timestamp)
    }

    /// Parse ISO8601 timestamp (with various fallback options)
    static func parseISO8601(_ timestamp: String) -> Date? {
        // First, try ISO8601DateFormatter for timestamps WITH explicit timezone (Z or +00:00)
        // These are genuinely UTC timestamps that need timezone conversion
        if let date = parseInternetDateTime(timestamp) { return date }
        
        // For timestamps WITHOUT timezone info (e.g., "2026-01-23T10:17:41.213599")
        // Backend uses datetime.now().isoformat() which is LOCAL time, not UTC
        // Do NOT append "Z" - that would incorrectly interpret local time as UTC
        // Parsed as local time (matches backend behavior)
        
        // Try with microseconds
        if let date = SharedDateFormatters.localMicroseconds.date(from: timestamp) { return date }
        
        // Try with milliseconds
        if let date = SharedDateFormatters.localMilliseconds.date(from: timestamp) { return date }
        
        // Try without fractional seconds
        if let date = SharedDateFormatters.localSeconds.date(from: timestamp) { return date }
        
        // Try date only (no time component, parsed as local midnight)
        if let date = SharedDateFormatters.localDateOnly.date(from: timestamp) { return date }

        // SQLite CURRENT_TIMESTAMP shape: "2026-06-29 14:45:00" (space-separated, tz-less UTC).
        // These are genuinely UTC and MUST be interpreted as such, unlike the 'T' branches above.
        if let date = SharedDateFormatters.utcMilliseconds.date(from: timestamp) { return date }

        if let date = SharedDateFormatters.utcSeconds.date(from: timestamp) { return date }

        return nil
    }
}
