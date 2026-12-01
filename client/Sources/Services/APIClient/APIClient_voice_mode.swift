import Foundation

/// The backend calls the native Voice Mode coordinator itself needs. The Voice Mode window is a web surface that calls every other `/voice-mode/` route directly, so none of those are modeled here.
struct VoiceModePackStatus: Decodable, Equatable {
    var state: String

    var isInstalled: Bool { state == "installed" }
}

struct VoiceModeSettings: Decodable, Equatable {
    var enabled: Bool
}

struct VoiceModeStatus: Decodable, Equatable {
    var pack: VoiceModePackStatus
    var settings: VoiceModeSettings
    var sessionActive: Bool
}

struct VoiceModeSettingsUpdate: Encodable {
    var enabled: Bool?
}

enum VoiceModeErrorText {
    /// A plain-language description of a failed Voice Mode request.
    static func message(for error: Error) -> String {
        if let apiError = error as? APIError {
            switch apiError {
            case .serverError(let statusCode) where statusCode == 409:
                return "Voice Mode is running or the request conflicts with its current state. Stop Voice Mode, then try again."
            case .serverError(let statusCode):
                return "Basil's backend returned an error (\(statusCode)) for Voice Mode."
            case .backendNotAvailable:
                return "Basil's backend is not available yet."
            default:
                break
            }
        }
        return error.localizedDescription
    }
}

extension APIClient {
    func getVoiceModeStatus() async throws -> VoiceModeStatus {
        try await get("/voice-mode/status", decoding: VoiceModeStatus.self, quiet: true)
    }

    func updateVoiceModeSettings(_ update: VoiceModeSettingsUpdate) async throws -> VoiceModeSettings {
        try await put("/voice-mode/settings", body: update, decoding: VoiceModeSettings.self)
    }
}
