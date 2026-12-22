import Foundation

public enum HelperModifierKey: String, CaseIterable, Sendable, Codable {
    case option
    case command
    case control
    case shift

    public static func from(_ raw: String) -> HelperModifierKey? {
        switch raw.lowercased() {
        case "option", "alt": return .option
        case "command", "cmd", "meta", "super": return .command
        case "control", "ctrl": return .control
        case "shift": return .shift
        default: return nil
        }
    }
}

public enum DoublePressEvent: Equatable, Sendable {
    case doublePress(modifier: HelperModifierKey, timestampMs: Int64)
    case release(modifier: HelperModifierKey, holdDurationMs: Int64)
}

/// Pure, headless double-press modifier state machine matching DoublePressDetector.swift.
public struct DoublePressFsm: Sendable {
    public var defaultThresholdMs: Int64
    private var thresholdsMs: [HelperModifierKey: Int64] = [:]
    private var lastPressMs: [HelperModifierKey: Int64] = [:]
    private var activeHoldStartMs: [HelperModifierKey: Int64] = [:]

    public init(defaultThresholdMs: Int64 = 300) {
        self.defaultThresholdMs = defaultThresholdMs
    }

    public mutating func setThreshold(_ thresholdMs: Int64, for modifier: HelperModifierKey) {
        thresholdsMs[modifier] = thresholdMs
    }

    public mutating func handleKeyDown(modifier: HelperModifierKey, timestampMs: Int64) -> DoublePressEvent? {
        let threshold = thresholdsMs[modifier] ?? defaultThresholdMs
        if let prev = lastPressMs[modifier], (timestampMs - prev) <= threshold {
            lastPressMs.removeValue(forKey: modifier)
            activeHoldStartMs[modifier] = timestampMs
            return .doublePress(modifier: modifier, timestampMs: timestampMs)
        }
        lastPressMs[modifier] = timestampMs
        return nil
    }

    public mutating func handleKeyUp(modifier: HelperModifierKey, timestampMs: Int64) -> DoublePressEvent? {
        guard let startedAt = activeHoldStartMs.removeValue(forKey: modifier) else {
            return nil
        }
        let holdMs = max(0, timestampMs - startedAt)
        return .release(modifier: modifier, holdDurationMs: holdMs)
    }

    public mutating func reset() {
        lastPressMs.removeAll()
        activeHoldStartMs.removeAll()
    }
}

public enum HelperControllerState: String, Equatable, Sendable, Codable {
    case idle
    case starting
    case recording
    case processing
    case failed
}

public enum HelperPressAction: Equatable, Sendable {
    case start(UUID)
    case cancelStartup
    case stopRecording
    case none
}

public enum HelperReleaseAction: Equatable, Sendable {
    case deferStop(UUID)
    case stopRecording
    case none
}

/// Headless port of TranscriptionHotkeyGestureState.swift shared with basil-hotkey-fsm.
public struct TranscriptionGestureFsm: Sendable {
    private struct OwnedStart {
        let id: UUID
        var hasDeferredStop = false
    }

    private var ownedStart: OwnedStart?

    public init() {}

    public mutating func acceptPress(controllerState: HelperControllerState) -> HelperPressAction {
        ownedStart = nil
        switch controllerState {
        case .idle, .failed:
            let id = UUID()
            ownedStart = OwnedStart(id: id)
            return .start(id)
        case .starting:
            return .cancelStartup
        case .recording:
            return .stopRecording
        case .processing:
            return .none
        }
    }

    public mutating func release(
        holdDurationMs: Int64,
        thresholdMs: Int64,
        pushToTalkEnabled: Bool,
        controllerState: HelperControllerState
    ) -> HelperReleaseAction {
        guard var gesture = ownedStart else {
            return .none
        }
        guard pushToTalkEnabled, holdDurationMs >= thresholdMs else {
            ownedStart = nil
            return .none
        }
        switch controllerState {
        case .recording:
            ownedStart = nil
            return .stopRecording
        case .idle, .starting:
            gesture.hasDeferredStop = true
            ownedStart = gesture
            return .deferStop(gesture.id)
        case .processing, .failed:
            ownedStart = nil
            return .none
        }
    }

    public mutating func consumeDeferredStop(for gestureID: UUID) -> Bool {
        guard let gesture = ownedStart, gesture.id == gestureID, gesture.hasDeferredStop else {
            return false
        }
        ownedStart = nil
        return true
    }

    public mutating func reset() {
        ownedStart = nil
    }
}
