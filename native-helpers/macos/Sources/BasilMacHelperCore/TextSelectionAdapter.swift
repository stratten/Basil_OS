import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// Real macOS AX selected-text reader and rich clipboard-preserving paste-back adapter.
public final class MacTextSelectionAdapter: @unchecked Sendable {
    public init() {}

    public func getSelectedText() -> [String: Any] {
        let sourceAppId = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
        if AXIsProcessTrusted(), let text = readSelectedTextViaAccessibility() {
            return [
                "text": text,
                "sourceAppId": sourceAppId ?? NSNull(),
                "method": "accessibility",
            ]
        }
        return [
            "text": NSNull(),
            "sourceAppId": sourceAppId ?? NSNull(),
            "method": "none",
        ]
    }

    public func insertText(text: String, mode: String) -> [String: Any] {
        let pasteboard = NSPasteboard.general
        let savedItems = snapshotPasteboard(pasteboard)

        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)

        if mode == "clipboard_only" {
            return ["inserted": true, "method": "clipboard_only"]
        }

        guard AXIsProcessTrusted() else {
            return ["inserted": false, "method": "accessibility_required"]
        }

        postCommandKey(keyCode: 9) // 'v'
        if mode == "paste_and_restore_clipboard" {
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.18) {
                self.restorePasteboard(NSPasteboard.general, items: savedItems)
            }
        }
        return ["inserted": true, "method": "paste_and_restore_clipboard"]
    }

    private func readSelectedTextViaAccessibility() -> String? {
        let systemWide = AXUIElementCreateSystemWide()
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(systemWide, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let element = focused else {
            return nil
        }
        var selected: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element as! AXUIElement, kAXSelectedTextAttribute as CFString, &selected) == .success else {
            return nil
        }
        return selected as? String
    }

    private func postCommandKey(keyCode: CGKeyCode) {
        let src = CGEventSource(stateID: .hidSystemState)
        if let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true) {
            down.flags = .maskCommand
            down.post(tap: .cghidEventTap)
        }
        if let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false) {
            up.flags = .maskCommand
            up.post(tap: .cghidEventTap)
        }
    }

    private func snapshotPasteboard(_ pb: NSPasteboard) -> [[NSPasteboard.PasteboardType: Data]] {
        guard let items = pb.pasteboardItems else { return [] }
        return items.map { item in
            var dict: [NSPasteboard.PasteboardType: Data] = [:]
            for type in item.types {
                if let data = item.data(forType: type) {
                    dict[type] = data
                }
            }
            return dict
        }
    }

    private func restorePasteboard(_ pb: NSPasteboard, items: [[NSPasteboard.PasteboardType: Data]]) {
        pb.clearContents()
        let restored: [NSPasteboardItem] = items.map { dict in
            let item = NSPasteboardItem()
            for (type, data) in dict {
                item.setData(data, forType: type)
            }
            return item
        }
        if !restored.isEmpty {
            pb.writeObjects(restored)
        }
    }
}
