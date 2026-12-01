import Foundation

@MainActor
final class AgentTaskFollowUpFocusRegistry {
    static let shared = AgentTaskFollowUpFocusRegistry()

    private struct Owner {
        var agentTaskId: String?
        var supportsFollowUp = false
        var isProcessing = false
        /// Answers whether the window hosting this owner is the key window right now. Owners that are their own window report focus through `focus` and `resignFocus` instead; an owner embedded in another window (the Board's Agents view) cannot, so it is asked at hotkey time.
        var isHostWindowKey: (() -> Bool)?
        let start: (String) -> Void
    }

    private var owners: [UUID: Owner] = [:]
    private var keyOwnerID: UUID?

    func register(ownerID: UUID, start: @escaping (String) -> Void) {
        owners[ownerID] = Owner(start: start)
    }

    func unregister(ownerID: UUID) {
        owners.removeValue(forKey: ownerID)
        if keyOwnerID == ownerID {
            keyOwnerID = nil
        }
    }

    func focus(ownerID: UUID) {
        guard owners[ownerID] != nil else { return }
        keyOwnerID = ownerID
    }

    func resignFocus(ownerID: UUID) {
        guard keyOwnerID == ownerID else { return }
        keyOwnerID = nil
    }

    /// Lets an owner that is embedded in another window say whether that window is key. Evaluated only when the hotkey is pressed, so it never holds stale focus state.
    func setHostWindowKeyProbe(ownerID: UUID, probe: @escaping () -> Bool) {
        guard var owner = owners[ownerID] else { return }
        owner.isHostWindowKey = probe
        owners[ownerID] = owner
    }

    func update(
        ownerID: UUID,
        agentTaskId: String?,
        isProcessing: Bool,
        supportsFollowUp: Bool
    ) {
        guard var owner = owners[ownerID] else { return }
        owner.agentTaskId = agentTaskId
        owner.isProcessing = isProcessing
        owner.supportsFollowUp = supportsFollowUp
        owners[ownerID] = owner
    }

    func startFocusedFollowUp() -> Bool {
        if let keyOwnerID, let owner = owners[keyOwnerID] {
            return startFollowUp(for: owner)
        }

        if let owner = owners.values.first(where: { $0.isHostWindowKey?() == true }) {
            return startFollowUp(for: owner)
        }

        // No agent task window is key: the user is in another app or another window, so the hotkey starts a new capture instead of continuing a task they are not looking at.
        return false
    }

    private func startFollowUp(for owner: Owner) -> Bool {
        guard owner.supportsFollowUp,
              !owner.isProcessing,
              let agentTaskId = owner.agentTaskId,
              !agentTaskId.isEmpty else {
            return false
        }

        owner.start(agentTaskId)
        return true
    }
}
