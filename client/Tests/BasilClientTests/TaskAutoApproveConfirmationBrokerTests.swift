import Foundation
import XCTest
@testable import BasilClient

@MainActor
final class TaskAutoApproveConfirmationBrokerTests: XCTestCase {
    private let prompt = ExecutionApprovalRiskPrompt(title: "Approve every command for this task?", message: "Basil will run every command.")

    private final class Presented {
        var questions: [(requestId: String, prompt: ExecutionApprovalRiskPrompt)] = []
    }

    private func makeBroker(timeout: TimeInterval = 60, presented: Presented) -> TaskAutoApproveConfirmationBroker {
        TaskAutoApproveConfirmationBroker(timeout: timeout) { requestId, prompt in
            presented.questions.append((requestId, prompt))
        }
    }

    /// Lets the question reach the window, which happens when `confirm` first runs.
    private func waitUntilAsked(_ presented: Presented, count: Int = 1) async {
        for _ in 0..<200 where presented.questions.count < count {
            await Task.yield()
        }
        XCTAssertEqual(presented.questions.count, count)
    }

    func testTheQuestionIsPutToTheWindowAndTheUsersYesComesBack() async {
        let presented = Presented()
        let broker = makeBroker(presented: presented)

        let answer = Task { await broker.confirm(requestId: "req-1", prompt: prompt) }
        await waitUntilAsked(presented)
        XCTAssertEqual(presented.questions.first?.requestId, "req-1")
        XCTAssertEqual(presented.questions.first?.prompt, prompt)
        XCTAssertTrue(broker.hasWaitingQuestion)

        XCTAssertTrue(broker.resolve(requestId: "req-1", allow: true))

        let allowed = await answer.value
        XCTAssertTrue(allowed)
        XCTAssertFalse(broker.hasWaitingQuestion)
    }

    func testTheUsersNoComesBack() async {
        let presented = Presented()
        let broker = makeBroker(presented: presented)

        let answer = Task { await broker.confirm(requestId: "req-1", prompt: prompt) }
        await waitUntilAsked(presented)
        broker.resolve(requestId: "req-1", allow: false)

        let allowed = await answer.value
        XCTAssertFalse(allowed)
    }

    func testAnAnswerToARequestThatAskedNothingIsIgnored() async {
        let presented = Presented()
        let broker = makeBroker(presented: presented)

        XCTAssertFalse(broker.resolve(requestId: "never-asked", allow: true))
        XCTAssertFalse(broker.hasWaitingQuestion)
    }

    func testAQuestionIsAnsweredOnlyOnce() async {
        let presented = Presented()
        let broker = makeBroker(presented: presented)

        let answer = Task { await broker.confirm(requestId: "req-1", prompt: prompt) }
        await waitUntilAsked(presented)
        XCTAssertTrue(broker.resolve(requestId: "req-1", allow: false))
        XCTAssertFalse(broker.resolve(requestId: "req-1", allow: true))

        let allowed = await answer.value
        XCTAssertFalse(allowed)
    }

    func testAnAnswerForOneRequestDoesNotAnswerAnother() async {
        let presented = Presented()
        let broker = makeBroker(presented: presented)

        let first = Task { await broker.confirm(requestId: "req-1", prompt: prompt) }
        let second = Task { await broker.confirm(requestId: "req-2", prompt: prompt) }
        await waitUntilAsked(presented, count: 2)

        broker.resolve(requestId: "req-2", allow: true)
        let secondAllowed = await second.value
        XCTAssertTrue(secondAllowed)
        XCTAssertTrue(broker.hasWaitingQuestion)

        broker.resolve(requestId: "req-1", allow: false)
        let firstAllowed = await first.value
        XCTAssertFalse(firstAllowed)
    }

    func testAClosingWindowAnswersEveryWaitingQuestionNo() async {
        let presented = Presented()
        let broker = makeBroker(presented: presented)

        let first = Task { await broker.confirm(requestId: "req-1", prompt: prompt) }
        let second = Task { await broker.confirm(requestId: "req-2", prompt: prompt) }
        await waitUntilAsked(presented, count: 2)

        broker.denyAll()

        let firstAllowed = await first.value
        let secondAllowed = await second.value
        XCTAssertFalse(firstAllowed)
        XCTAssertFalse(secondAllowed)
        XCTAssertFalse(broker.hasWaitingQuestion)
    }

    func testAQuestionLeftUnansweredIsAnsweredNo() async {
        let presented = Presented()
        let broker = makeBroker(timeout: 0.05, presented: presented)

        let allowed = await broker.confirm(requestId: "req-1", prompt: prompt)

        XCTAssertFalse(allowed)
        XCTAssertFalse(broker.hasWaitingQuestion)
    }

    func testAnAnswerThatArrivesAfterTheTimeoutIsIgnored() async {
        let presented = Presented()
        let broker = makeBroker(timeout: 0.05, presented: presented)

        _ = await broker.confirm(requestId: "req-1", prompt: prompt)

        XCTAssertFalse(broker.resolve(requestId: "req-1", allow: true))
    }

    func testAskingAgainForAWaitingRequestAnswersTheEarlierQuestionNo() async {
        let presented = Presented()
        let broker = makeBroker(presented: presented)

        let earlier = Task { await broker.confirm(requestId: "req-1", prompt: prompt) }
        await waitUntilAsked(presented)
        let later = Task { await broker.confirm(requestId: "req-1", prompt: prompt) }
        await waitUntilAsked(presented, count: 2)

        let earlierAllowed = await earlier.value
        XCTAssertFalse(earlierAllowed)
        XCTAssertTrue(broker.hasWaitingQuestion)

        broker.resolve(requestId: "req-1", allow: true)
        let laterAllowed = await later.value
        XCTAssertTrue(laterAllowed)
    }
}
