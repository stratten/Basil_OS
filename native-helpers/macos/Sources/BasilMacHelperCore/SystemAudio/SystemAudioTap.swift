import AudioToolbox
import AVFoundation
import Foundation

/// What a system-audio tap records: everything the default output plays except Basil itself, or one app together with its helper processes.
enum SystemAudioTapTarget: Sendable {
    case globalOutput
    case process(pid: pid_t, name: String)

    var sourceName: String {
        switch self {
        case .globalOutput: "System Audio"
        case .process(_, let name): name
        }
    }

    var backupBaseName: String {
        switch self {
        case .globalOutput: "SystemAudio"
        case .process(_, let name): name
        }
    }
}

/// A CoreAudio process tap attached to a private aggregate device on the default output, ported from the client's `ProcessTap` and `SystemOutputTap`.
@available(macOS 14.2, *)
final class SystemAudioTap: @unchecked Sendable {
    let target: SystemAudioTapTarget
    private let context: String

    private var processTapID: AudioObjectID = .unknown
    private var aggregateDeviceID: AudioObjectID = .unknown
    private var deviceProcID: AudioDeviceIOProcID?
    private(set) var tapStreamDescription: AudioStreamBasicDescription?
    private(set) var activated = false

    init(target: SystemAudioTapTarget) {
        self.target = target
        self.context = "SystemAudioTap(\(target.sourceName))"
    }

    func activate() throws {
        guard !activated else { return }
        activated = true

        let tapDescription: CATapDescription
        let aggregateName: String
        switch target {
        case .globalOutput:
            let excluded = (try? AudioObjectID.translatePIDToProcessObjectID(pid: ProcessInfo.processInfo.processIdentifier)).map { [$0] } ?? []
            let ownHostExcluded = excluded + Self.parentProcessObjectIDs()
            tapDescription = CATapDescription(stereoGlobalTapButExcludeProcesses: ownHostExcluded)
            tapDescription.name = "Basil System Audio"
            aggregateName = "Basil System Audio"
        case .process(let pid, _):
            let objectID = try AudioObjectID.translatePIDToProcessObjectID(pid: pid)
            guard objectID.isValid else { throw "Tap stream description not available" }
            tapDescription = CATapDescription(stereoMixdownOfProcesses: Self.processObjectIDsForTap(selectedObjectID: objectID))
            aggregateName = "Tap-\(pid)"
        }
        tapDescription.uuid = UUID()
        tapDescription.muteBehavior = .unmuted

        var tapID: AUAudioObjectID = .unknown
        var err = AudioHardwareCreateProcessTap(tapDescription, &tapID)
        guard err == noErr else {
            switch target {
            case .globalOutput: throw "Global system output tap creation failed with error \(err)"
            case .process: throw "Process tap creation failed with error \(err)"
            }
        }
        processTapID = tapID

        let outputUID = try AudioObjectID.readDefaultSystemOutputDevice().readDeviceUID()
        tapStreamDescription = try tapID.readAudioTapStreamBasicDescription()

        let description: [String: Any] = [
            kAudioAggregateDeviceNameKey: aggregateName,
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceMainSubDeviceKey: outputUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapDriftCompensationKey: true,
                kAudioSubTapUIDKey: tapDescription.uuid.uuidString,
            ]],
        ]
        err = AudioHardwareCreateAggregateDevice(description as CFDictionary, &aggregateDeviceID)
        guard err == noErr else {
            AudioHardwareDestroyProcessTap(processTapID)
            processTapID = .unknown
            switch target {
            case .globalOutput: throw "Failed to create global system output aggregate device: \(err)"
            case .process: throw "Failed to create aggregate device: \(err)"
            }
        }
        DevLogger.shared.info("Tap activated with aggregate device \(aggregateDeviceID)", context: context)
    }

    func run(on queue: DispatchQueue, ioBlock: @escaping AudioDeviceIOBlock) throws {
        guard activated, aggregateDeviceID.isValid else { throw "Tap stream description not available" }
        var err = AudioDeviceCreateIOProcIDWithBlock(&deviceProcID, aggregateDeviceID, queue, ioBlock)
        guard err == noErr else { throw "Failed to create device I/O proc: \(err)" }
        err = AudioDeviceStart(aggregateDeviceID, deviceProcID)
        guard err == noErr else { throw "Failed to start audio device: \(err)" }
    }

    func invalidate() {
        guard activated else { return }
        activated = false
        if aggregateDeviceID.isValid {
            var err = AudioDeviceStop(aggregateDeviceID, deviceProcID)
            if err != noErr { DevLogger.shared.warning("Failed to stop aggregate device: \(err)", context: context) }
            if let deviceProcID {
                err = AudioDeviceDestroyIOProcID(aggregateDeviceID, deviceProcID)
                if err != noErr { DevLogger.shared.warning("Failed to destroy device I/O proc: \(err)", context: context) }
                self.deviceProcID = nil
            }
            err = AudioHardwareDestroyAggregateDevice(aggregateDeviceID)
            if err != noErr { DevLogger.shared.warning("Failed to destroy aggregate device: \(err)", context: context) }
            aggregateDeviceID = .unknown
        }
        if processTapID.isValid {
            let err = AudioHardwareDestroyProcessTap(processTapID)
            if err != noErr { DevLogger.shared.warning("Failed to destroy audio tap: \(err)", context: context) }
            processTapID = .unknown
        }
    }

    deinit {
        invalidate()
    }

    /// The helper runs as a child of the Basil desktop host, whose own playback must stay out of a global capture just as the Swift app excluded itself. The host plays audio from its helper processes, so the whole bundle family is excluded.
    private static func parentProcessObjectIDs() -> [AudioObjectID] {
        let parent = getppid()
        guard parent > 1, let parentObjectID = try? AudioObjectID.translatePIDToProcessObjectID(pid: parent), parentObjectID.isValid else { return [] }
        guard let parentBundleID = parentObjectID.readProcessBundleID(), let processObjectIDs = try? AudioObjectID.readProcessList() else {
            return [parentObjectID]
        }
        let family = parentBundleIDForProcessTap(from: parentBundleID)
        var result = processObjectIDs.filter { objectID in
            guard let bundleID = objectID.readProcessBundleID() else { return false }
            return parentBundleIDForProcessTap(from: bundleID) == family
        }
        if !result.contains(parentObjectID) { result.append(parentObjectID) }
        return result
    }

    private static func processObjectIDsForTap(selectedObjectID: AudioObjectID) -> [AudioObjectID] {
        guard let selectedBundleID = selectedObjectID.readProcessBundleID() else { return [selectedObjectID] }
        let selectedParentBundleID = parentBundleIDForProcessTap(from: selectedBundleID)
        guard let processObjectIDs = try? AudioObjectID.readProcessList() else { return [selectedObjectID] }
        var result = processObjectIDs.filter { objectID in
            guard objectID.readProcessIsRunningOutput(), let bundleID = objectID.readProcessBundleID() else { return false }
            return parentBundleIDForProcessTap(from: bundleID) == selectedParentBundleID
        }
        if !result.contains(selectedObjectID) { result.append(selectedObjectID) }
        return result
    }

    private static func parentBundleIDForProcessTap(from bundleID: String) -> String {
        let parts = bundleID.split(separator: ".").map(String.init)
        if let helperIndex = parts.firstIndex(where: { $0.lowercased().contains("helper") }), helperIndex > 0 {
            return parts[..<helperIndex].joined(separator: ".")
        }
        return AudioAppNameResolver.parentBundleID(from: bundleID)
    }
}
