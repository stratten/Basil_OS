import AppKit
import XCTest
@testable import BasilMacHelperCore

final class AssistantOutputTests: XCTestCase {
    func testContainsMarkdownMatchesSwiftPatterns() {
        XCTAssertTrue(AssistantOutputMarkdown.containsMarkdown("## Title"))
        XCTAssertTrue(AssistantOutputMarkdown.containsMarkdown("intro\n### Sub"))
        XCTAssertTrue(AssistantOutputMarkdown.containsMarkdown("a **bold** word"))
        XCTAssertTrue(AssistantOutputMarkdown.containsMarkdown("an *italic* word"))
        XCTAssertTrue(AssistantOutputMarkdown.containsMarkdown("run `ls`"))
        XCTAssertFalse(AssistantOutputMarkdown.containsMarkdown("Plain sentence with 2 * 3 math."))
        XCTAssertFalse(AssistantOutputMarkdown.containsMarkdown(""))
    }

    func testAttributedStringStripsMarkersAndAppliesTraits() {
        let result = AssistantOutputMarkdown.attributedString("Say **hi** to *you* via `cmd`.")
        XCTAssertEqual(result.string, "Say hi to you via cmd.")
        let bold = result.attribute(.font, at: 4, effectiveRange: nil) as? NSFont
        XCTAssertTrue(bold?.fontDescriptor.symbolicTraits.contains(.bold) ?? false)
        let italic = result.attribute(.font, at: 10, effectiveRange: nil) as? NSFont
        XCTAssertTrue(italic?.fontDescriptor.symbolicTraits.contains(.italic) ?? false)
        let code = result.attribute(.font, at: 18, effectiveRange: nil) as? NSFont
        XCTAssertTrue(code?.fontDescriptor.symbolicTraits.contains(.monoSpace) ?? false)
        XCTAssertNotNil(result.attribute(.backgroundColor, at: 18, effectiveRange: nil))
        XCTAssertNil(result.attribute(.font, at: 0, effectiveRange: nil))
    }

    func testAttributedStringHandlesNonAsciiRuns() {
        let result = AssistantOutputMarkdown.attributedString("🌿 **café** done")
        XCTAssertEqual(result.string, "🌿 café done")
    }

    func testSelectionAcceptanceRejectsWholeContentReads() {
        XCTAssertTrue(TextSelectionDetector.acceptsSelection(text: "short", range: nil))
        XCTAssertFalse(TextSelectionDetector.acceptsSelection(text: String(repeating: "a", count: 501), range: nil))
        XCTAssertFalse(TextSelectionDetector.acceptsSelection(text: "abc", range: CFRange(location: 1, length: 0)))
        let long = String(repeating: "b", count: 600)
        XCTAssertFalse(TextSelectionDetector.acceptsSelection(text: long, range: CFRange(location: 0, length: 600)))
        XCTAssertTrue(TextSelectionDetector.acceptsSelection(text: long, range: CFRange(location: 10, length: 600)))
        XCTAssertTrue(TextSelectionDetector.acceptsSelection(text: "abc", range: CFRange(location: 0, length: 3)))
    }

    func testSelectionConfidence() {
        XCTAssertEqual(TextSelectionDetector.confidence(selectedText: "lo w", containingText: "hello world"), 0.9)
        XCTAssertEqual(TextSelectionDetector.confidence(selectedText: "zzz", containingText: "hello"), 0.5)
    }

    func testRpcCasesAreInertWithoutLiveHardware() throws {
        let router = MacHelperRpcRouter()
        let detect = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":1,"method":"text.detectSelection","params":{}}"#))
        XCTAssertTrue(detect.contains(#""hasSelection":false"#))
        XCTAssertTrue(detect.contains(#""applicationName":"Unknown""#))
        let paste = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":2,"method":"text.pasteAssistantOutput","params":{"text":"x"}}"#))
        XCTAssertTrue(paste.contains(#""pasted":false"#))
        let copy = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":3,"method":"text.copyAssistantOutput","params":{"text":"x"}}"#))
        XCTAssertTrue(copy.contains(#""copied":false"#))
        let missingPid = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":4,"method":"apps.activateAndAwaitFrontmost","params":{}}"#))
        XCTAssertTrue(missingPid.contains("pid is required"))
        let front = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":5,"method":"apps.frontmostProcess","params":{}}"#))
        XCTAssertTrue(front.contains(#""pid""#))
    }
}
