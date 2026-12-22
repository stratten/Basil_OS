@preconcurrency import CoreGraphics
import Foundation

public struct MacHotkeyBindingSpec: Sendable, Equatable {
    public let id: String
    public let keyCode: Int?
    public let modifiers: Set<HelperModifierKey>
    public let doublePressModifier: HelperModifierKey?
    public let thresholdMs: Int64

    public init(
        id: String,
        keyCode: Int? = nil,
        modifiers: Set<HelperModifierKey> = [],
        doublePressModifier: HelperModifierKey? = nil,
        thresholdMs: Int64 = 300
    ) {
        self.id = id
        self.keyCode = keyCode
        self.modifiers = modifiers
        self.doublePressModifier = doublePressModifier
        self.thresholdMs = thresholdMs
    }

    public static func parse(_ raw: [String: Any]) -> MacHotkeyBindingSpec? {
        guard let id = raw["id"] as? String, !id.isEmpty else { return nil }
        let keyCode = (raw["keyCode"] as? NSNumber)?.intValue
        let modStrings = (raw["modifiers"] as? [String]) ?? []
        let modifiers = Set(modStrings.compactMap { HelperModifierKey.from($0) })
        let doublePressRaw = raw["doublePressModifier"] as? String
        let doublePressMod = doublePressRaw.flatMap { HelperModifierKey.from($0) }
        let threshold = (raw["thresholdMs"] as? NSNumber)?.int64Value
            ?? (raw["doublePressWindowMs"] as? NSNumber)?.int64Value
            ?? 300
        return MacHotkeyBindingSpec(
            id: id,
            keyCode: keyCode,
            modifiers: modifiers,
            doublePressModifier: doublePressMod,
            thresholdMs: threshold
        )
    }
}

/// Real macOS CGEventTap global hotkey monitor with headless DoublePressFsm + chord matching
/// and interactive capture mode. Emits JSON-RPC notifications via `onEvent`.
public final class MacHotkeyMonitor: @unchecked Sendable {
    public typealias EventEmitter = @Sendable (_ method: String, _ params: [String: Any]) -> Void

    private let lock = NSLock()
    private let onEvent: EventEmitter
    private var bindings: [MacHotkeyBindingSpec] = []
    private var doublePressFsm = DoublePressFsm()
    private var previousModifiers: Set<HelperModifierKey> = []
    private var capturingBindingId: String?
    /// Key-combination bindings whose key is down, by key code, so the key-up can report a release and hold time.
    private var heldCombinations: [Int: (bindingIds: [String], downAtMs: Int64)] = [:]

    private var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var tapRunLoop: CFRunLoop?
    private var tapThread: Thread?

    public init(onEvent: @escaping EventEmitter) {
        self.onEvent = onEvent
    }

    deinit {
        stopTap()
    }

    @discardableResult
    public func configure(bindings rawBindings: [[String: Any]], startLiveTap: Bool = true) -> (registered: [String], conflicts: [[String: Any]], tapActive: Bool) {
        let parsed = rawBindings.compactMap { MacHotkeyBindingSpec.parse($0) }
        var seenSignatures: [String: String] = [:]
        var conflicts: [[String: Any]] = []
        var registered: [String] = []

        lock.lock()
        self.bindings = parsed
        // The double-press state is kept across reconfiguration: the app re-registers bindings when a recording starts (to add Escape), and resetting here would drop the hold that push-to-talk needs to see released.
        for spec in parsed {
            if let dp = spec.doublePressModifier {
                doublePressFsm.setThreshold(spec.thresholdMs, for: dp)
            }
            let sig = signature(for: spec)
            if let existing = seenSignatures[sig] {
                conflicts.append(["bindingId": spec.id, "conflictsWith": existing])
            } else {
                seenSignatures[sig] = spec.id
                registered.append(spec.id)
            }
        }
        lock.unlock()

        let active = startLiveTap ? ensureTapRunning() : false
        return (registered, conflicts, active)
    }

    @discardableResult
    public func startCapture(bindingId: String, startLiveTap: Bool = true) -> Bool {
        lock.lock()
        capturingBindingId = bindingId
        lock.unlock()
        return startLiveTap ? ensureTapRunning() : true
    }

    public func cancelCapture() {
        lock.lock()
        capturingBindingId = nil
        lock.unlock()
    }

    /// Process a key-down event (invoked by CGEventTap or unit tests).
    public func handleKeyDown(keyCode: Int, modifiers: Set<HelperModifierKey>, timestampMs: Int64, isRepeat: Bool = false) {
        lock.lock()
        if isRepeat {
            lock.unlock()
            return
        }
        if let captureId = capturingBindingId {
            capturingBindingId = nil
            lock.unlock()
            onEvent("event.hotkeys.captured", [
                "bindingId": captureId,
                "keyCode": keyCode,
                "modifiers": modifiers.map(\.rawValue).sorted(),
                "isDoublePress": false,
                "timestampMs": timestampMs,
            ])
            return
        }
        let matching = bindings.filter { spec in
            spec.doublePressModifier == nil && spec.keyCode == keyCode && spec.modifiers == modifiers
        }
        if matching.isEmpty {
            heldCombinations.removeValue(forKey: keyCode)
        } else {
            heldCombinations[keyCode] = (matching.map(\.id), timestampMs)
        }
        lock.unlock()

        for spec in matching {
            onEvent("event.hotkeys.triggered", [
                "bindingId": spec.id,
                "phase": "press",
                "keyCode": keyCode,
                "modifiers": modifiers.map(\.rawValue).sorted(),
                "timestampMs": timestampMs,
            ])
        }
    }

    /// Process a key-up event: a held key-combination binding reports its release with the hold time, which push-to-talk uses.
    public func handleKeyUp(keyCode: Int, timestampMs: Int64) {
        lock.lock()
        let held = heldCombinations.removeValue(forKey: keyCode)
        lock.unlock()
        guard let held else { return }
        for bindingId in held.bindingIds {
            onEvent("event.hotkeys.triggered", [
                "bindingId": bindingId,
                "phase": "release",
                "keyCode": keyCode,
                "holdDurationMs": max(0, timestampMs - held.downAtMs),
                "timestampMs": timestampMs,
            ])
        }
    }

    /// Process a modifier flags-changed event (invoked by CGEventTap or unit tests).
    public func handleFlagsChanged(currentModifiers: Set<HelperModifierKey>, timestampMs: Int64) {
        lock.lock()
        let added = currentModifiers.subtracting(previousModifiers)
        let removed = previousModifiers.subtracting(currentModifiers)
        previousModifiers = currentModifiers

        var eventsToEmit: [(String, [String: Any])] = []

        for mod in added {
            if let ev = doublePressFsm.handleKeyDown(modifier: mod, timestampMs: timestampMs) {
                if case .doublePress(let m, let ts) = ev {
                    if let captureId = capturingBindingId {
                        capturingBindingId = nil
                        eventsToEmit.append(("event.hotkeys.captured", [
                            "bindingId": captureId,
                            "doublePressModifier": m.rawValue,
                            "modifiers": [m.rawValue],
                            "isDoublePress": true,
                            "timestampMs": ts,
                        ]))
                    } else {
                        for spec in bindings where spec.doublePressModifier == m {
                            eventsToEmit.append(("event.hotkeys.triggered", [
                                "bindingId": spec.id,
                                "phase": "press",
                                "modifier": m.rawValue,
                                "timestampMs": ts,
                            ]))
                        }
                    }
                }
            }
        }

        for mod in removed {
            if let ev = doublePressFsm.handleKeyUp(modifier: mod, timestampMs: timestampMs) {
                if case .release(let m, let holdMs) = ev {
                    for spec in bindings where spec.doublePressModifier == m {
                        eventsToEmit.append(("event.hotkeys.triggered", [
                            "bindingId": spec.id,
                            "phase": "release",
                            "modifier": m.rawValue,
                            "holdDurationMs": holdMs,
                            "timestampMs": timestampMs,
                        ]))
                    }
                }
            }
        }
        lock.unlock()

        for (method, params) in eventsToEmit {
            onEvent(method, params)
        }
    }

    public func stopTap() {
        lock.lock()
        let tap = eventTap
        let source = runLoopSource
        let rl = tapRunLoop
        eventTap = nil
        runLoopSource = nil
        tapRunLoop = nil
        tapThread = nil
        lock.unlock()

        if let tap {
            CGEvent.tapEnable(tap: tap, enable: false)
        }
        if let rl, let source {
            CFRunLoopRemoveSource(rl, source, .commonModes)
            CFRunLoopStop(rl)
        }
    }

    private func ensureTapRunning() -> Bool {
        lock.lock()
        if eventTap != nil {
            lock.unlock()
            return true
        }
        lock.unlock()

        let mask =
            (CGEventMask(1) << CGEventType.keyDown.rawValue) |
            (CGEventMask(1) << CGEventType.keyUp.rawValue) |
            (CGEventMask(1) << CGEventType.flagsChanged.rawValue)

        let refcon = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: mask,
            callback: { _, type, event, userInfo in
                guard let userInfo else { return Unmanaged.passUnretained(event) }
                let monitor = Unmanaged<MacHotkeyMonitor>.fromOpaque(userInfo).takeUnretainedValue()
                let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
                let mods = MacHotkeyMonitor.extractModifiers(event.flags)
                if type == .keyDown {
                    let code = Int(event.getIntegerValueField(.keyboardEventKeycode))
                    let isRepeat = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
                    monitor.handleKeyDown(keyCode: code, modifiers: mods, timestampMs: nowMs, isRepeat: isRepeat)
                } else if type == .keyUp {
                    let code = Int(event.getIntegerValueField(.keyboardEventKeycode))
                    monitor.handleKeyUp(keyCode: code, timestampMs: nowMs)
                } else if type == .flagsChanged {
                    monitor.handleFlagsChanged(currentModifiers: mods, timestampMs: nowMs)
                } else if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                    monitor.reenableTapIfNeeded()
                }
                return Unmanaged.passUnretained(event)
            },
            userInfo: refcon
        ) else {
            return false
        }

        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        lock.lock()
        self.eventTap = tap
        self.runLoopSource = source
        lock.unlock()

        let thread = Thread { [weak self] in
            guard let self else { return }
            self.lock.lock()
            let currentTap = self.eventTap
            let currentSource = self.runLoopSource
            let rl = CFRunLoopGetCurrent()
            self.tapRunLoop = rl
            self.lock.unlock()
            guard let currentTap, let currentSource else { return }
            CFRunLoopAddSource(rl, currentSource, .commonModes)
            CGEvent.tapEnable(tap: currentTap, enable: true)
            CFRunLoopRun()
        }
        thread.name = "BasilMacHelper.CGEventTap"
        lock.lock()
        self.tapThread = thread
        lock.unlock()
        thread.start()
        return true
    }

    private func reenableTapIfNeeded() {
        lock.lock()
        let tap = eventTap
        lock.unlock()
        if let tap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
    }

    private static func extractModifiers(_ flags: CGEventFlags) -> Set<HelperModifierKey> {
        var mods: Set<HelperModifierKey> = []
        if flags.contains(.maskAlternate) { mods.insert(.option) }
        if flags.contains(.maskCommand) { mods.insert(.command) }
        if flags.contains(.maskControl) { mods.insert(.control) }
        if flags.contains(.maskShift) { mods.insert(.shift) }
        return mods
    }

    private func signature(for spec: MacHotkeyBindingSpec) -> String {
        if let dp = spec.doublePressModifier {
            return "dp:\(dp.rawValue)"
        }
        let mods = spec.modifiers.map(\.rawValue).sorted().joined(separator: "+")
        return "key:\(spec.keyCode ?? -1):\(mods)"
    }
}
