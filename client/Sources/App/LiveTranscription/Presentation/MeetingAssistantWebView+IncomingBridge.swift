import AppKit
import Foundation
@preconcurrency import WebKit

extension MeetingAssistantWebView {
    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        Task { @MainActor in
            handleMessage(body: message.body)
        }
    }

    func handleMessage(body: Any) {
        guard let dict = body as? [String: Any],
              let typeString = dict["type"] as? String,
              let intent = MeetingBridgeIntent(rawValue: typeString) else {
            #if DEBUG
            DevLogger.shared.info("[MeetingAssistantWebView \(instanceId)] Unknown or malformed message", context: "LiveTranscription")
            #endif
            return
        }

        // `closeWindow`, `minimizeWindow`, `setWindowPinned`, `toggleWindowCollapse`,
        // `chromeHeight`, and `setCompanionPaneExtent` are handled here because they are pure
        // chrome concerns of this host;
        // every other intent is forwarded, still typed, to the coordinator via
        // `onIntent`, which validates domain-specific fields (e.g. resolving a
        // process id against `availableAudioProcesses`) before mutating the
        // shared view model. `reactReady` is both recorded here and forwarded
        // so an analysis window can deliver its pending result after the
        // renderer handshake.
        switch intent {
        case .reactReady:
            guard (dict["protocolVersion"] as? NSNumber)?.intValue == meetingBridgeProtocolVersion else {
                #if DEBUG
                DevLogger.shared.error("[MeetingAssistantWebView \(instanceId)] Rejected unsupported bridge protocol", context: "LiveTranscription")
                #endif
                return
            }
            hasReceivedReady = true
            onIntent?(intent, dict)
        case .closeWindow:
            onClose?()
        case .minimizeWindow:
            onMinimize?()
        case .setWindowPinned:
            guard let pinned = dict["pinned"] as? Bool else { return }
            onSetWindowPinned?(pinned)
        case .toggleWindowCollapse:
            guard let collapsed = dict["collapsed"] as? Bool else { return }
            onToggleCollapse?(collapsed)
        case .chromeHeight:
            guard let height = (dict["height"] as? NSNumber)?.doubleValue,
                  height.isFinite,
                  height > 0 else {
                return
            }
            updateDragAreaHeight(CGFloat(height))
        case .setCompanionPaneExtent:
            guard let width = (dict["width"] as? NSNumber)?.doubleValue,
                  width.isFinite,
                  width >= 0 else {
                return
            }
            onCompanionPaneExtent?(CGFloat(width))
        case .pickCompanionFolder:
            // Native open panel owned by this host; no shared state, so it is not forwarded to the coordinator.
            presentCompanionFolderPicker()
        case .openExternalUrl:
            // Pure host concern: only web links and mail links leave the app, and `file:` or any other scheme is refused here even though the renderer already filters.
            guard let rawURL = dict["url"] as? String,
                  let url = URL(string: rawURL),
                  let scheme = url.scheme?.lowercased(),
                  ["http", "https", "mailto"].contains(scheme) else {
                return
            }
            openExternalLink(url)
        case .openDetachedAgentTaskWindow:
            guard let rootTaskId = dict["rootTaskId"] as? String, !rootTaskId.isEmpty else {
                return
            }
            DetachedAgentTaskWindowManager.shared.open(
                rootTaskId: rootTaskId,
                originatingWindow: webView.window
            )
        case .openGraphTarget:
            guard let originType = dict["originType"] as? String,
                  let originId = dict["originId"] as? String,
                  !originType.isEmpty,
                  !originId.isEmpty else {
                return
            }
            if originType == "conversation" {
                DetachedConversationThreadWindowManager.shared.open(
                    conversationId: originId,
                    originatingWindow: webView.window
                )
            } else {
                AgentTaskOriginNavigator.open(
                    originType: originType,
                    originId: originId,
                    originatingWindow: webView.window
                )
            }
        default:
            onIntent?(intent, dict)
        }
    }
}
