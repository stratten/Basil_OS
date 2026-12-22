import AppKit
import CoreGraphics
import Foundation

/// Port of `MarkdownUtils.containsMarkdown` and `markdownToAttributedString`, and of Dill's paste helpers, so a Dill answer pastes and copies exactly as it does from the Swift host.
public enum AssistantOutputMarkdown {
    private static let markdownPatterns = [
        #"(^|\n)###\s*.+"#,
        #"(^|\n)##\s*.+"#,
        #"\*\*[^*]+\*\*"#,
        #"(?<!\*)\*[^*]+\*(?!\*)"#,
        #"`[^`]+`"#,
    ]

    public static func containsMarkdown(_ text: String) -> Bool {
        markdownPatterns.contains { text.range(of: $0, options: .regularExpression) != nil }
    }

    /// Bold, italic, and code runs carry traits only, with no font family, so the receiving app keeps its own fonts.
    public static func attributedString(_ markdown: String) -> NSAttributedString {
        let result = NSMutableAttributedString(string: markdown)
        replaceMatches(in: result, pattern: #"\*\*([^*]+)\*\*"#) { range in
            if let font = NSFont(descriptor: NSFontDescriptor().withSymbolicTraits(.bold), size: 0) {
                result.addAttribute(.font, value: font, range: range)
            }
        }
        replaceMatches(in: result, pattern: #"(?<!\*)\*([^*]+)\*(?!\*)"#) { range in
            if let existing = result.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont {
                result.addAttribute(.font, value: NSFontManager.shared.convert(existing, toHaveTrait: .italicFontMask), range: range)
            } else if let font = NSFont(descriptor: NSFontDescriptor().withSymbolicTraits(.italic), size: 0) {
                result.addAttribute(.font, value: font, range: range)
            }
        }
        replaceMatches(in: result, pattern: #"`([^`]+)`"#) { range in
            result.addAttribute(.font, value: NSFont.monospacedSystemFont(ofSize: 0, weight: .regular), range: range)
            result.addAttribute(.backgroundColor, value: NSColor.controlBackgroundColor, range: range)
        }
        return result
    }

    /// Replaces each match with its first capture group, last match first so earlier ranges stay valid, then styles the replaced run.
    private static func replaceMatches(in text: NSMutableAttributedString, pattern: String, style: (NSRange) -> Void) {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return }
        let current = text.string as NSString
        for match in regex.matches(in: current as String, range: NSRange(location: 0, length: current.length)).reversed() {
            let content = current.substring(with: match.range(at: 1))
            text.replaceCharacters(in: match.range, with: content)
            style(NSRange(location: match.range.location, length: (content as NSString).length))
        }
    }

    /// Puts the answer on the clipboard as Swift does: Markdown as plain text plus RTF, anything else as plain text.
    static func writeToPasteboard(_ text: String, rich: Bool) -> Bool {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        guard rich else {
            pasteboard.setString(text, forType: .string)
            return false
        }
        let attributed = attributedString(text)
        pasteboard.setString(attributed.string, forType: .string)
        guard containsMarkdown(text),
              let rtf = attributed.rtf(from: NSRange(location: 0, length: attributed.length), documentAttributes: [:]) else {
            return false
        }
        pasteboard.setData(rtf, forType: .rtf)
        return true
    }
}

public final class AssistantOutputPasteboard: @unchecked Sendable {
    public init() {}

    /// `pasteRichAssistantSession` or `pasteAssistantSession`: Markdown is pasted with Paste and Match Style so bold and lists survive in the target app's font; plain text with Command-V. The clipboard keeps the answer afterwards.
    public func paste(text: String) -> [String: Any] {
        guard AXIsProcessTrusted() else { return ["pasted": false, "reason": "accessibility_required"] }
        let rich = AssistantOutputMarkdown.containsMarkdown(text)
        _ = AssistantOutputMarkdown.writeToPasteboard(text, rich: rich)
        postPasteShortcut(matchStyle: rich)
        return ["pasted": true, "matchStyle": rich]
    }

    /// `copyRichTextToClipboard` (`rich`) or `copyMarkdownToClipboard`.
    public func copy(text: String, rich: Bool) -> [String: Any] {
        let wroteRtf = AssistantOutputMarkdown.writeToPasteboard(text, rich: rich)
        return ["copied": true, "rtf": wroteRtf]
    }

    /// The running app that is frontmost right now. The helper's main thread blocks on stdin, so pending workspace updates are pumped first.
    public static func frontmostProcessIdentifier() -> pid_t? {
        RunLoop.current.run(mode: .default, before: Date())
        return NSWorkspace.shared.frontmostApplication?.processIdentifier
    }

    /// `activateAndAwaitFrontmost`: activates the app and waits up to 1.5 seconds for macOS to report it frontmost.
    public func activateAndAwaitFrontmost(processIdentifier: pid_t, timeout: TimeInterval = 1.5) -> [String: Any] {
        guard let application = NSRunningApplication(processIdentifier: processIdentifier), !application.isTerminated else {
            return ["activated": false, "reason": "not_running"]
        }
        let requested: Bool
        if #available(macOS 14.0, *) {
            requested = application.activate()
        } else {
            requested = application.activate(options: [.activateIgnoringOtherApps])
        }
        guard requested else { return ["activated": false, "reason": "refused"] }
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if Self.frontmostProcessIdentifier() == processIdentifier { return ["activated": true] }
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
        }
        return ["activated": Self.frontmostProcessIdentifier() == processIdentifier]
    }

    private func postPasteShortcut(matchStyle: Bool) {
        let source = CGEventSource(stateID: .hidSystemState)
        let flags: CGEventFlags = matchStyle ? [.maskCommand, .maskShift] : .maskCommand
        let keyDown = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: true)
        keyDown?.flags = flags
        let keyUp = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: false)
        keyUp?.flags = flags
        keyDown?.post(tap: .cgAnnotatedSessionEventTap)
        keyUp?.post(tap: .cgAnnotatedSessionEventTap)
    }
}
