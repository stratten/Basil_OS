import Foundation

@MainActor
protocol ReactDateTimeSettingsBridgeOutput: AnyObject {
    func sendInit(settings: GeneralSettings)
    func sendSnapshot(settings: GeneralSettings)
    func sendIntentResult(requestId: String, status: String, message: String?)
    func sendLoadError(message: String)
}

extension ReactDateTimeSettingsWebView: ReactDateTimeSettingsBridgeOutput {
    func sendInit(settings: GeneralSettings) {
        var event = stateEvent(type: "init", settings: settings)
        event["protocolVersion"] = 1
        callJS("window.basilDateTimeSettings && window.basilDateTimeSettings.onEvent", args: event)
    }

    func sendSnapshot(settings: GeneralSettings) {
        let event = stateEvent(type: "snapshot", settings: settings)
        callJS("window.basilDateTimeSettings && window.basilDateTimeSettings.onEvent", args: event)
    }

    func sendIntentResult(requestId: String, status: String, message: String?) {
        var event: [String: Any] = ["type": "intentResult", "requestId": requestId, "status": status]
        if let message {
            event["message"] = message
        }
        callJS("window.basilDateTimeSettings && window.basilDateTimeSettings.onEvent", args: event)
    }

    func sendLoadError(message: String) {
        let event: [String: Any] = ["type": "loadError", "message": message]
        callJS("window.basilDateTimeSettings && window.basilDateTimeSettings.onEvent", args: event)
    }

    private func stateEvent(type: String, settings: GeneralSettings) -> [String: Any] {
        [
            "type": type,
            "dateDisplayStyle": settings.dateDisplayStyle,
            "dateFormat": settings.dateFormat,
            "timeFormat": settings.timeFormat,
        ]
    }
}
