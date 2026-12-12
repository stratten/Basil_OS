import XCTest
@testable import BasilClient

/// Pins the behavior of `DateFormattingUtils` parsing after its formatters became shared and immutable, by comparing against freshly constructed reference formatters.
final class DateFormattingUtilsTests: XCTestCase {
    private func referenceLocalDate(_ text: String, format: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .current
        formatter.dateFormat = format
        return formatter.date(from: text)
    }

    private func referenceUTCDate(_ text: String, format: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = format
        return formatter.date(from: text)
    }

    func testInternetDateTimeParsesTimezoneQualifiedTimestampsWithAndWithoutFractionalSeconds() {
        let fractional = DateFormattingUtils.parseInternetDateTime("2026-01-23T10:17:41.213Z")
        let whole = DateFormattingUtils.parseInternetDateTime("2026-01-23T10:17:41Z")
        let offset = DateFormattingUtils.parseInternetDateTime("2026-01-23T05:17:41-05:00")

        XCTAssertEqual(fractional?.timeIntervalSince1970 ?? 0, 1_769_163_461.213, accuracy: 0.001)
        XCTAssertEqual(whole?.timeIntervalSince1970, 1_769_163_461)
        XCTAssertEqual(offset?.timeIntervalSince1970, 1_769_163_461)
    }

    func testInternetDateTimeRejectsTimezoneLessAndMalformedText() {
        XCTAssertNil(DateFormattingUtils.parseInternetDateTime("2026-01-23T10:17:41.213599"))
        XCTAssertNil(DateFormattingUtils.parseInternetDateTime("2026-01-23"))
        XCTAssertNil(DateFormattingUtils.parseInternetDateTime(""))
        XCTAssertNil(DateFormattingUtils.parseInternetDateTime("not a date"))
    }

    func testParseISO8601MatchesReferenceForEveryAcceptedShape() {
        XCTAssertEqual(
            DateFormattingUtils.parseISO8601("2026-01-23T10:17:41.213599"),
            referenceLocalDate("2026-01-23T10:17:41.213599", format: "yyyy-MM-dd'T'HH:mm:ss.SSSSSS")
        )
        XCTAssertEqual(
            DateFormattingUtils.parseISO8601("2026-01-23T10:17:41.213"),
            referenceLocalDate("2026-01-23T10:17:41.213", format: "yyyy-MM-dd'T'HH:mm:ss.SSS")
        )
        XCTAssertEqual(
            DateFormattingUtils.parseISO8601("2026-01-23T10:17:41"),
            referenceLocalDate("2026-01-23T10:17:41", format: "yyyy-MM-dd'T'HH:mm:ss")
        )
        XCTAssertEqual(
            DateFormattingUtils.parseISO8601("2026-01-23"),
            referenceLocalDate("2026-01-23", format: "yyyy-MM-dd")
        )
        XCTAssertEqual(
            DateFormattingUtils.parseISO8601("2026-06-29 14:45:00"),
            referenceUTCDate("2026-06-29 14:45:00", format: "yyyy-MM-dd HH:mm:ss")
        )
        XCTAssertEqual(
            DateFormattingUtils.parseISO8601("2026-06-29 14:45:00.125"),
            referenceUTCDate("2026-06-29 14:45:00.125", format: "yyyy-MM-dd HH:mm:ss.SSS")
        )
        XCTAssertEqual(DateFormattingUtils.parseISO8601("2026-01-23T10:17:41Z")?.timeIntervalSince1970, 1_769_163_461)
    }

    func testParseISO8601ReturnsNilForUnparseableText() {
        XCTAssertNil(DateFormattingUtils.parseISO8601(""))
        XCTAssertNil(DateFormattingUtils.parseISO8601("yesterday"))
        XCTAssertNil(DateFormattingUtils.parseISO8601("2026-13-45T99:99:99"))
    }

    func testSharedParsersGiveIdenticalResultsUnderConcurrentUse() {
        let timestamps = [
            "2026-01-23T10:17:41.213Z",
            "2026-01-23T10:17:41.213599",
            "2026-01-23T10:17:41",
            "2026-06-29 14:45:00",
            "2026-01-23"
        ]
        let expected = timestamps.map { DateFormattingUtils.parseISO8601($0) }
        let lock = NSLock()
        var mismatches = 0

        DispatchQueue.concurrentPerform(iterations: 400) { iteration in
            let index = iteration % timestamps.count
            let actual = DateFormattingUtils.parseISO8601(timestamps[index])
            if actual != expected[index] {
                lock.lock()
                mismatches += 1
                lock.unlock()
            }
        }

        XCTAssertEqual(mismatches, 0)
    }
}

/// The native client only carries the date and time preferences to the web views; the web side formats with them.
final class DateDisplayPreferencesTests: XCTestCase {
    func testDefaultsFollowTheSystem() {
        let preferences = DateDisplayPreferences()
        XCTAssertEqual(preferences.style, .relative)
        XCTAssertEqual(preferences.dateFormat, .system)
        XCTAssertEqual(preferences.timeFormat, .system)
    }

    func testBuildsFromGeneralSettings() {
        let settings = GeneralSettings(hasCompletedOnboarding: true, dateDisplayStyle: "absolute", dateFormat: "dmy_text", timeFormat: "24h")
        let preferences = DateDisplayPreferences(settings: settings)
        XCTAssertEqual(preferences, DateDisplayPreferences(style: .absolute, dateFormat: .dayMonthYearText, timeFormat: .twentyFourHour))
    }

    func testAnUnrecognizedValueFallsBackToItsDefault() {
        let settings = GeneralSettings(hasCompletedOnboarding: true, dateDisplayStyle: "sometimes", dateFormat: "yy-mm", timeFormat: "36h")
        XCTAssertEqual(DateDisplayPreferences(settings: settings), DateDisplayPreferences())
    }

    func testRawValuesMatchTheBackendAndTheWebSide() {
        XCTAssertEqual(DateFormatKind.allCases.map(\.rawValue), ["system", "mdy_text", "dmy_text", "mdy_numeric", "dmy_numeric", "ymd_numeric"])
        XCTAssertEqual(TimeFormatKind.allCases.map(\.rawValue), ["system", "12h", "24h"])
    }

    func testGeneralSettingsFromAnOlderBackendUseTheDefaults() throws {
        let data = Data(#"{"has_completed_onboarding": true, "date_display_style": "absolute"}"#.utf8)
        let settings = try JSONDecoder().decode(GeneralSettings.self, from: data)
        XCTAssertEqual(settings.dateFormat, "system")
        XCTAssertEqual(settings.timeFormat, "system")
    }

    func testWebPayloadCarriesAllThreeFields() {
        let preferences = DateDisplayPreferences(style: .absolute, dateFormat: .yearMonthDayNumeric, timeFormat: .twelveHour)
        XCTAssertEqual(preferences.webPayloadJSON, #"{"dateFormat":"ymd_numeric","style":"absolute","timeFormat":"12h"}"#)
        XCTAssertEqual(preferences.firstPaintScriptSource, #"window.__basilDateDisplay={"dateFormat":"ymd_numeric","style":"absolute","timeFormat":"12h"};"#)
        XCTAssertTrue(preferences.applyScriptSource.contains("window.__basilApplyDateDisplay("))
    }

    func testTheFactoryInstallsTheFirstPaintScript() async {
        let preferences = DateDisplayPreferences(style: .absolute, dateFormat: .monthDayYearNumeric, timeFormat: .twentyFourHour)
        let sources = await MainActor.run {
            BasilWebViewConfigurationFactory.makeConfiguration(dateDisplay: preferences)
                .userContentController.userScripts.map(\.source)
        }
        XCTAssertTrue(sources.contains(preferences.firstPaintScriptSource))
    }

    func testTheStoreOnlyPublishesRealChanges() {
        let store = DateDisplayPreferenceStore.shared
        let original = store.preferences
        defer { store.update(original) }

        store.update(DateDisplayPreferences(style: .absolute, dateFormat: .dayMonthYearNumeric, timeFormat: .twentyFourHour))
        XCTAssertEqual(store.preferences.dateFormat, .dayMonthYearNumeric)
        store.update(DateDisplayPreferences(style: .relative, dateFormat: .system, timeFormat: .system))
        XCTAssertEqual(store.preferences, DateDisplayPreferences())
    }
}

/// Builds the settings update a Date & Time page asks for.
final class DateTimeSettingsIntentTests: XCTestCase {
    func testAnyOneFieldIsEnough() {
        XCTAssertEqual(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["dateFormat": "dmy_numeric"])?.dateFormat, "dmy_numeric")
        XCTAssertEqual(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["timeFormat": "24h"])?.timeFormat, "24h")
        XCTAssertEqual(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["dateDisplayStyle": "absolute"])?.dateDisplayStyle, "absolute")
    }

    func testOnlyTheNamedFieldsAreSet() {
        let update = ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["dateFormat": "mdy_text"])
        XCTAssertNil(update?.dateDisplayStyle)
        XCTAssertNil(update?.timeFormat)
    }

    func testNamingNoFieldIsRejected() {
        XCTAssertNil(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["requestId": "abc"]))
    }

    func testAnyUnrecognizedValueRejectsTheWholeIntent() {
        XCTAssertNil(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["dateFormat": "yy-mm"]))
        XCTAssertNil(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["timeFormat": "36h"]))
        XCTAssertNil(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["dateDisplayStyle": "sometimes"]))
        XCTAssertNil(ReactDateTimeSettingsWebView.dateDisplayUpdate(from: ["dateFormat": "mdy_text", "timeFormat": 24]))
    }
}
