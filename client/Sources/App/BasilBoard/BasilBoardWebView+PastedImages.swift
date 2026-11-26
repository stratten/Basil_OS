import Foundation

extension BasilBoardFileDropTarget {
    /// The picked-files callback that returns attachments to this text box. Matches what a file drop on the same box emits.
    var filesPickedCallback: String {
        switch self {
        case .home: return "onFilesPicked"
        case .conversation: return "onConversationFilesPicked"
        case .todoWorkspace: return "onTodoWorkspaceFilesPicked"
        case .todoReference: return "onTodoReferenceFilesPicked"
        }
    }
}

extension BasilBoardWebView {
    /// Saves images pasted into a Board text box as files and hands them back to that box as ordinary attachments.
    /// The conversation has its own message, so only the Home, To-Do workspace and To-Do detail boxes arrive here.
    func savePastedImages(target rawTarget: Any?, dataUrls rawDataUrls: Any?) {
        guard let rawTarget = rawTarget as? String,
              let target = BasilBoardFileDropTarget(rawValue: rawTarget),
              target != .conversation else {
            DevLogger.shared.warning(
                "[BasilBoardWebView] Ignored pasted images without a valid target",
                context: "BasilBoard"
            )
            return
        }
        let dataUrls = rawDataUrls as? [String] ?? []
        do {
            let urls = try ConversationPastedImageAttachmentWriter.writePastedImageDataURLs(
                dataUrls,
                filenamePrefix: "board_paste"
            )
            guard !urls.isEmpty else { return }
            emitBridgeCallback(target.filesPickedCallback, payload: ["paths": urls.map(\.path)])
        } catch {
            emitBridgeCallback(
                "onPastedImagesFailed",
                payload: ["target": target.rawValue, "message": error.localizedDescription]
            )
        }
    }
}
