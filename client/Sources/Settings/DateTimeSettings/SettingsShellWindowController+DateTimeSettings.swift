import AppKit
@preconcurrency import WebKit

extension SettingsShellWindowController {
    func wireDateTimeSettingsWebView(_ dateTimeWebView: ReactDateTimeSettingsWebView) {
        dateTimeWebView.onReady = { [weak self] in
            Task { @MainActor in
                await self?.loadDateTimeSettingsAndSendInit()
            }
        }
        dateTimeWebView.onUpdateDateDisplaySettings = { [weak self] requestId, update in
            Task { @MainActor in
                await self?.putDateDisplaySettings(requestId: requestId, update: update)
            }
        }
        dateTimeWebView.onMalformedIntent = { type in
            #if DEBUG
            DevLogger.shared.error("[DATE_TIME_SETTINGS] Malformed intent: \(type)", context: "SettingsShellWindowController")
            #endif
        }
    }

    private func loadDateTimeSettingsAndSendInit() async {
        dateTimeLoadGeneration += 1
        let generation = dateTimeLoadGeneration
        if let settings = await APIClient.shared.getGeneralSettings() {
            guard generation == dateTimeLoadGeneration, let dateTimeWebView else { return }
            dateTimeWebView.sendInit(settings: settings)
        } else {
            guard generation == dateTimeLoadGeneration, let dateTimeWebView else { return }
            dateTimeWebView.sendLoadError(message: "Failed to load Date & Time settings.")
        }
    }

    private func putDateDisplaySettings(requestId: String, update: GeneralSettingsUpdate) async {
        guard let dateTimeWebView else { return }
        dateTimeLoadGeneration += 1
        if let updated = await APIClient.shared.updateGeneralSettings(settingsUpdate: update) {
            APIClient.shared.cacheGeneralSettings(updated)
            dateTimeWebView.sendIntentResult(requestId: requestId, status: "success", message: nil)
            dateTimeWebView.sendSnapshot(settings: updated)
        } else {
            dateTimeWebView.sendIntentResult(requestId: requestId, status: "error", message: "Failed to save the date and time preferences.")
        }
    }
}
