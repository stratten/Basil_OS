import XCTest
@testable import BasilClient

@MainActor
final class AgentTaskFollowUpFocusRegistryTests: XCTestCase {
    func testFocusedEligibleOwnerStartsItsFollowUp() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        var startedTaskId: String?
        registry.register(ownerID: owner) { startedTaskId = $0 }
        registry.update(
            ownerID: owner,
            agentTaskId: "root-task",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.focus(ownerID: owner)

        XCTAssertTrue(registry.startFocusedFollowUp())
        XCTAssertEqual(startedTaskId, "root-task")
        registry.unregister(ownerID: owner)
    }

    func testProcessingOwnerCannotStartFollowUp() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        registry.register(ownerID: owner) { _ in XCTFail("Must not start") }
        registry.update(
            ownerID: owner,
            agentTaskId: "root-task",
            isProcessing: true,
            supportsFollowUp: true
        )
        registry.focus(ownerID: owner)

        XCTAssertFalse(registry.startFocusedFollowUp())
        registry.unregister(ownerID: owner)
    }

    func testEligibleOwnerThatIsNotFocusedDoesNotStartFollowUp() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        registry.register(ownerID: owner) { _ in XCTFail("Must not start") }
        registry.update(
            ownerID: owner,
            agentTaskId: "root-task",
            isProcessing: false,
            supportsFollowUp: true
        )

        XCTAssertFalse(registry.startFocusedFollowUp())
        registry.unregister(ownerID: owner)
    }

    func testOwnerThatResignedFocusDoesNotStartFollowUp() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        registry.register(ownerID: owner) { _ in XCTFail("Must not start") }
        registry.update(
            ownerID: owner,
            agentTaskId: "root-task",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.focus(ownerID: owner)
        registry.resignFocus(ownerID: owner)

        XCTAssertFalse(registry.startFocusedFollowUp())
        registry.unregister(ownerID: owner)
    }

    func testResignedWindowDoesNotHandTheFollowUpToAnotherUnfocusedOwner() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let resignedOwner = UUID()
        let otherOwner = UUID()
        registry.register(ownerID: resignedOwner) { _ in XCTFail("Resigned owner must not start") }
        registry.register(ownerID: otherOwner) { _ in XCTFail("Unfocused owner must not start") }
        for owner in [resignedOwner, otherOwner] {
            registry.update(
                ownerID: owner,
                agentTaskId: "root-\(owner.uuidString)",
                isProcessing: false,
                supportsFollowUp: true
            )
        }
        registry.focus(ownerID: resignedOwner)
        registry.resignFocus(ownerID: resignedOwner)

        XCTAssertFalse(registry.startFocusedFollowUp())

        registry.unregister(ownerID: resignedOwner)
        registry.unregister(ownerID: otherOwner)
    }

    func testKeyWindowOwnerWinsOverEmbeddedOwnerWhoseHostIsAlsoKey() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let embeddedOwner = UUID()
        let detachedOwner = UUID()
        var startedOwner: UUID?

        registry.register(ownerID: embeddedOwner) { _ in startedOwner = embeddedOwner }
        registry.register(ownerID: detachedOwner) { _ in startedOwner = detachedOwner }
        registry.update(
            ownerID: embeddedOwner,
            agentTaskId: "embedded-root",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.update(
            ownerID: detachedOwner,
            agentTaskId: "detached-root",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.setHostWindowKeyProbe(ownerID: embeddedOwner) { true }
        registry.focus(ownerID: detachedOwner)

        XCTAssertTrue(registry.startFocusedFollowUp())
        XCTAssertEqual(startedOwner, detachedOwner)

        registry.unregister(ownerID: detachedOwner)
        registry.unregister(ownerID: embeddedOwner)
    }

    func testProcessingKeyWindowBlocksEligibleEmbeddedOwner() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let embeddedOwner = UUID()
        let processingDetachedOwner = UUID()
        registry.register(ownerID: embeddedOwner) { _ in XCTFail("Embedded owner must not start") }
        registry.register(ownerID: processingDetachedOwner) { _ in XCTFail("Processing detached window must not start") }
        registry.update(
            ownerID: embeddedOwner,
            agentTaskId: "embedded-root",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.update(
            ownerID: processingDetachedOwner,
            agentTaskId: "detached-root",
            isProcessing: true,
            supportsFollowUp: true
        )
        registry.setHostWindowKeyProbe(ownerID: embeddedOwner) { true }
        registry.focus(ownerID: processingDetachedOwner)

        XCTAssertFalse(registry.startFocusedFollowUp())

        registry.unregister(ownerID: processingDetachedOwner)
        registry.unregister(ownerID: embeddedOwner)
    }

    func testEmbeddedOwnerStartsFollowUpWhenItsHostWindowIsKey() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        var startedTaskId: String?
        registry.register(ownerID: owner) { startedTaskId = $0 }
        registry.update(
            ownerID: owner,
            agentTaskId: "board-root",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.setHostWindowKeyProbe(ownerID: owner) { true }

        XCTAssertTrue(registry.startFocusedFollowUp())
        XCTAssertEqual(startedTaskId, "board-root")
        registry.unregister(ownerID: owner)
    }

    func testEmbeddedOwnerDoesNotStartFollowUpWhenItsHostWindowIsNotKey() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        registry.register(ownerID: owner) { _ in XCTFail("Must not start") }
        registry.update(
            ownerID: owner,
            agentTaskId: "board-root",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.setHostWindowKeyProbe(ownerID: owner) { false }

        XCTAssertFalse(registry.startFocusedFollowUp())
        registry.unregister(ownerID: owner)
    }

    func testProcessingEmbeddedOwnerInKeyWindowCannotStartFollowUp() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        registry.register(ownerID: owner) { _ in XCTFail("Must not start") }
        registry.update(
            ownerID: owner,
            agentTaskId: "board-root",
            isProcessing: true,
            supportsFollowUp: true
        )
        registry.setHostWindowKeyProbe(ownerID: owner) { true }

        XCTAssertFalse(registry.startFocusedFollowUp())
        registry.unregister(ownerID: owner)
    }

    func testEmbeddedOwnerStartsFollowUpAfterFocusedStatusUpdate() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        var startedTaskId: String?
        registry.register(ownerID: owner) { startedTaskId = $0 }
        registry.setHostWindowKeyProbe(ownerID: owner) { true }
        registry.update(
            ownerID: owner,
            agentTaskId: "board-root",
            isProcessing: false,
            supportsFollowUp: true
        )

        XCTAssertTrue(registry.startFocusedFollowUp())
        XCTAssertEqual(startedTaskId, "board-root")
        registry.unregister(ownerID: owner)
    }

    func testUnregisteredEmbeddedOwnerCannotStartFollowUp() {
        let registry = AgentTaskFollowUpFocusRegistry.shared
        let owner = UUID()
        registry.register(ownerID: owner) { _ in XCTFail("Must not start") }
        registry.update(
            ownerID: owner,
            agentTaskId: "board-root",
            isProcessing: false,
            supportsFollowUp: true
        )
        registry.setHostWindowKeyProbe(ownerID: owner) { true }
        registry.unregister(ownerID: owner)

        XCTAssertFalse(registry.startFocusedFollowUp())
    }
}
