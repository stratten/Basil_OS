import AppKit
import ApplicationServices
import Foundation

/// Port of the Swift host's `TextSelectionService.detectTextSelection`, which Dill uses to seed a session with the user's current selection.
public final class TextSelectionDetector: @unchecked Sendable {
    public init() {}

    public func detect() -> [String: Any] {
        guard AXIsProcessTrusted() else { return Self.empty }
        RunLoop.current.run(mode: .default, before: Date())
        let appName = NSWorkspace.shared.frontmostApplication?.localizedName ?? "Unknown"

        if let focused = focusedElement(), let result = extractSelection(from: focused, appName: appName) {
            return result
        }
        if let appElement = applicationElement(named: appName), let result = extractSelection(from: appElement, appName: appName) {
            return result
        }
        if let result = clipboardFallback(appName: appName) {
            return result
        }
        return Self.empty
    }

    static var empty: [String: Any] {
        [
            "hasSelection": false,
            "selectedText": "",
            "containingText": "",
            "applicationName": "Unknown",
            "confidence": 0.0,
        ]
    }

    static func confidence(selectedText: String, containingText: String) -> Double {
        if containingText.contains(selectedText) { return 0.9 }
        return selectedText.isEmpty ? 0.0 : 0.5
    }

    /// The range checks that tell a real selection apart from an element reporting its whole content.
    static func acceptsSelection(text: String, range: CFRange?) -> Bool {
        guard let range else { return text.count <= 500 }
        if range.length == 0 { return false }
        if range.location == 0 && range.length == text.count && text.count > 500 { return false }
        return true
    }

    private func extractSelection(from element: AXUIElement, appName: String) -> [String: Any]? {
        guard let selectedText = selectedText(of: element), !selectedText.isEmpty else { return nil }
        let containingText = containingText(of: element) ?? ""
        return [
            "hasSelection": true,
            "selectedText": selectedText,
            "containingText": containingText,
            "applicationName": appName,
            "confidence": Self.confidence(selectedText: selectedText, containingText: containingText),
        ]
    }

    private func focusedElement() -> AXUIElement? {
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else {
            return nil
        }
        return (focused as! AXUIElement)
    }

    private func applicationElement(named appName: String) -> AXUIElement? {
        guard let app = NSWorkspace.shared.runningApplications.first(where: { $0.localizedName == appName && $0.isActive }) else {
            return nil
        }
        return AXUIElementCreateApplication(app.processIdentifier)
    }

    private func selectedText(of element: AXUIElement) -> String? {
        for attribute in [kAXSelectedTextAttribute as String, kAXValueAttribute as String] {
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
                  let text = value as? String, !text.isEmpty else {
                continue
            }
            if Self.acceptsSelection(text: text, range: selectedRange(of: element)) { return text }
        }
        return nil
    }

    private func selectedRange(of element: AXUIElement) -> CFRange? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXValueGetTypeID() else {
            return nil
        }
        var range = CFRange()
        return AXValueGetValue(value as! AXValue, .cfRange, &range) ? range : nil
    }

    private func containingText(of element: AXUIElement) -> String? {
        for attribute in [kAXValueAttribute as String, "AXContents", "AXTextContent"] {
            var value: CFTypeRef?
            if AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
               let text = value as? String, !text.isEmpty {
                return text
            }
        }
        return nil
    }

    /// Command-C fallback: succeeds only when the copy changed the clipboard to new, non-empty text; the user's clipboard text is restored either way.
    private func clipboardFallback(appName: String) -> [String: Any]? {
        let pasteboard = NSPasteboard.general
        let original = pasteboard.string(forType: .string)
        let originalChangeCount = pasteboard.changeCount
        guard let keyDown = CGEvent(keyboardEventSource: nil, virtualKey: 8, keyDown: true),
              let keyUp = CGEvent(keyboardEventSource: nil, virtualKey: 8, keyDown: false) else {
            return nil
        }
        keyDown.flags = .maskCommand
        keyUp.flags = .maskCommand
        keyDown.post(tap: .cghidEventTap)
        keyUp.post(tap: .cghidEventTap)
        usleep(50_000)

        let copied = pasteboard.string(forType: .string)
        let changed = pasteboard.changeCount > originalChangeCount
        pasteboard.clearContents()
        if let original { pasteboard.setString(original, forType: .string) }
        guard changed, let copied, !copied.isEmpty, copied != original else { return nil }
        return [
            "hasSelection": true,
            "selectedText": copied,
            "containingText": "",
            "applicationName": appName,
            "confidence": 0.95,
        ]
    }
}
