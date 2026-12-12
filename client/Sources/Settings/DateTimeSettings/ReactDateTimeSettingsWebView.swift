import Foundation
@preconcurrency import WebKit

@MainActor
final class ReactDateTimeSettingsWebView: NSObject {
    private let webView: WKWebView

    var onReady: (() -> Void)?
    var onUpdateDateDisplaySettings: ((String, GeneralSettingsUpdate) -> Void)?
    var onMalformedIntent: ((String) -> Void)?

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        webView.configuration.userContentController.add(
            ReactDateTimeSettingsWeakScriptMessageHandler(self),
            name: "basilDateTimeSettingsBridge"
        )
    }

    func callJS(_ function: String, args: Any...) {
        guard args.count == 1 else { return }
        webView.callBasilEventHandler(
            function,
            event: args[0],
            logTag: "DATE_TIME_SETTINGS_WEB",
            logContext: "ReactDateTimeSettingsWebView"
        )
    }

    func tearDown() {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "basilDateTimeSettingsBridge")
    }

    fileprivate func handleScriptMessage(_ message: WKScriptMessage) {
        guard message.name == "basilDateTimeSettingsBridge",
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else {
            return
        }

        switch type {
        case "reactReady":
            guard (body["protocolVersion"] as? NSNumber)?.intValue == 1 else {
                onMalformedIntent?("reactReady")
                return
            }
            onReady?()
        case "updateDateDisplaySettings":
            guard let requestId = body["requestId"] as? String,
                  let update = Self.dateDisplayUpdate(from: body) else {
                onMalformedIntent?("updateDateDisplaySettings")
                return
            }
            onUpdateDateDisplaySettings?(requestId, update)
        default:
            onMalformedIntent?(type)
        }
    }

    /// The settings update a page's intent asks for, or nil when it names no field or any named field holds an unrecognized value. Each field is optional so one control can change one setting without resending the others.
    nonisolated static func dateDisplayUpdate(from body: [String: Any]) -> GeneralSettingsUpdate? {
        var update = GeneralSettingsUpdate()
        var namedAField = false
        if let raw = body["dateDisplayStyle"] {
            guard let style = raw as? String, DateDisplayStyle(rawValue: style) != nil else { return nil }
            update.dateDisplayStyle = style
            namedAField = true
        }
        if let raw = body["dateFormat"] {
            guard let format = raw as? String, DateFormatKind(rawValue: format) != nil else { return nil }
            update.dateFormat = format
            namedAField = true
        }
        if let raw = body["timeFormat"] {
            guard let format = raw as? String, TimeFormatKind(rawValue: format) != nil else { return nil }
            update.timeFormat = format
            namedAField = true
        }
        return namedAField ? update : nil
    }
}

private final class ReactDateTimeSettingsWeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: ReactDateTimeSettingsWebView?

    init(_ target: ReactDateTimeSettingsWebView) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.handleScriptMessage(message)
    }
}
