import AppKit
import Foundation

@MainActor
enum BasilBoardNativeTabWindowRegistry {
    typealias WindowOpener = @MainActor () -> Void

    private static func productionOpeners(originatingWindowFrame: NSRect?) -> [String: WindowOpener] {
        [
            "chats": {
                ConversationWidgetManager.shared.show()
            },
            "agent_tasks": {
                AgentTaskResultWidgetController.showStandaloneHistory(
                    originatingWindowFrame: originatingWindowFrame
                )
            },
            // The same standalone Notetaker window the menu bar item opens, so detaching from the Board gives the same header, status bubble and recording controls instead of a second Board-chrome window.
            "meetings": {
                (NSApp.delegate as? AppDelegate)?.statusBarManager?.windowCoordinator.meetingSessionCoordinator.showStandaloneWebMeeting()
            },
        ]
    }

    @discardableResult
    static func open(
        tabId: String,
        originatingWindowFrame: NSRect? = nil,
        openers: [String: WindowOpener]? = nil
    ) -> Bool {
        let registry = openers ?? productionOpeners(originatingWindowFrame: originatingWindowFrame)
        guard let opener = registry[tabId] else {
            DevLogger.shared.error(
                "[BasilBoardNativeTabWindowRegistry] Rejected unregistered native tabId: \(tabId)",
                context: "BasilBoard"
            )
            return false
        }
        opener()
        return true
    }
}
