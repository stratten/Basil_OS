import Foundation

// Corresponds to the GeneralSettings Pydantic model on the backend
struct GeneralSettings: Codable, Hashable {
    var hasCompletedOnboarding: Bool
    var dateDisplayStyle: String
    var dateFormat: String
    var timeFormat: String

    enum CodingKeys: String, CodingKey {
        case hasCompletedOnboarding = "has_completed_onboarding"
        case dateDisplayStyle = "date_display_style"
        case dateFormat = "date_format"
        case timeFormat = "time_format"
    }

    init(hasCompletedOnboarding: Bool, dateDisplayStyle: String = "relative", dateFormat: String = "system", timeFormat: String = "system") {
        self.hasCompletedOnboarding = hasCompletedOnboarding
        self.dateDisplayStyle = dateDisplayStyle
        self.dateFormat = dateFormat
        self.timeFormat = timeFormat
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        hasCompletedOnboarding = try container.decodeIfPresent(Bool.self, forKey: .hasCompletedOnboarding) ?? false
        dateDisplayStyle = try container.decodeIfPresent(String.self, forKey: .dateDisplayStyle) ?? "relative"
        dateFormat = try container.decodeIfPresent(String.self, forKey: .dateFormat) ?? "system"
        timeFormat = try container.decodeIfPresent(String.self, forKey: .timeFormat) ?? "system"
    }
}

// Corresponds to the GeneralSettingsUpdate Pydantic model on the backend
struct GeneralSettingsUpdate: Codable {
    var hasCompletedOnboarding: Bool? = nil
    var dateDisplayStyle: String? = nil
    var dateFormat: String? = nil
    var timeFormat: String? = nil

    enum CodingKeys: String, CodingKey {
        case hasCompletedOnboarding = "has_completed_onboarding"
        case dateDisplayStyle = "date_display_style"
        case dateFormat = "date_format"
        case timeFormat = "time_format"
    }
}
