import XCTest
@testable import BasilClient

@MainActor
final class AgentTaskResultWebViewPinTests: XCTestCase {
    private func send(_ body: [String: Any], to host: AgentTaskResultWebView) {
        host.handleMessage(name: "agentTaskBridge", body: body)
    }

    func testAWindowThatCannotBePinnedStartsWithNoPinState() {
        let host = AgentTaskResultWebView()

        XCTAssertNil(host.initialWindowPinned)
    }

    func testSetWindowPinnedCallsTheHostAndKeepsTheLatestChoiceForTheNextInit() {
        let host = AgentTaskResultWebView()
        host.initialWindowPinned = true
        var received: [Bool] = []
        host.onSetWindowPinned = { received.append($0) }

        send(["type": "setWindowPinned", "pinned": false], to: host)
        XCTAssertEqual(received, [false])
        XCTAssertEqual(host.initialWindowPinned, false, "A page reload sends the init message again and must show the choice, not the original state.")

        send(["type": "setWindowPinned", "pinned": true], to: host)
        XCTAssertEqual(received, [false, true])
        XCTAssertEqual(host.initialWindowPinned, true)
    }

    func testAMalformedSetWindowPinnedMessageChangesNothing() {
        let host = AgentTaskResultWebView()
        host.initialWindowPinned = true
        var calls = 0
        host.onSetWindowPinned = { _ in calls += 1 }

        send(["type": "setWindowPinned"], to: host)
        send(["type": "setWindowPinned", "pinned": "no"], to: host)

        XCTAssertEqual(calls, 0)
        XCTAssertEqual(host.initialWindowPinned, true)
    }

    func testSetWindowPinnedWithNoHandlerDoesNotCrash() {
        let host = AgentTaskResultWebView()

        send(["type": "setWindowPinned", "pinned": true], to: host)

        XCTAssertEqual(host.initialWindowPinned, true)
    }
}
