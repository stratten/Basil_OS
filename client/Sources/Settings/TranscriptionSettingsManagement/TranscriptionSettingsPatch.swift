import Foundation

/// The transcription settings a caller wants to change. Only the fields that are set are sent, so the server leaves every other setting as it is stored.
struct TranscriptionSettingsPatch: Encodable, Equatable {
    var widgetSize: WidgetSize?
    var widgetPosition: WidgetPosition?
    var isWidgetMinimized: Bool?

    enum CodingKeys: String, CodingKey {
        case widgetSize = "widget_size"
        case widgetPosition = "widget_position"
        case isWidgetMinimized = "is_widget_minimized"
    }

    func encodedBody() throws -> Data {
        try JSONEncoder().encode(self)
    }
}

/// The server's answer to `PATCH /settings/transcription`: the full merged settings.
struct TranscriptionSettingsUpdateResponse: Decodable {
    let status: String
    let updatedSettings: TranscriptionSettings

    enum CodingKeys: String, CodingKey {
        case status
        case updatedSettings = "updated_settings"
    }
}

extension TranscriptionSettings {
    /// Returns a copy with the fields named in the patch replaced. Used to keep the local cache correct when the server's answer cannot be decoded.
    func applying(_ change: TranscriptionSettingsPatch) -> TranscriptionSettings {
        applying(
            widgetSize: change.widgetSize,
            widgetPosition: change.widgetPosition,
            isWidgetMinimized: change.isWidgetMinimized
        )
    }
}
