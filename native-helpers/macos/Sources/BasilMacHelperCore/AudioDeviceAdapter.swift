import CoreAudio
import Foundation

/// Real CoreAudio device enumeration and passive mic/output activity probe for Meeting Detection.
public final class MacAudioAdapter: @unchecked Sendable {
    public init() {}

    public func listDevices() -> [String: Any] {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var dataSize: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &dataSize) == noErr,
              dataSize > 0 else {
            return ["inputs": [], "outputs": [], "runningAudioApps": []]
        }
        let count = Int(dataSize) / MemoryLayout<AudioDeviceID>.size
        var deviceIds = Array<AudioDeviceID>(repeating: 0, count: count)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &dataSize, &deviceIds) == noErr else {
            return ["inputs": [], "outputs": [], "runningAudioApps": []]
        }

        var inputs: [[String: Any]] = []
        var outputs: [[String: Any]] = []
        for devId in deviceIds {
            let name = deviceName(devId) ?? "Device \(devId)"
            let uid = deviceUID(devId) ?? String(devId)
            if channelCount(devId, scope: kAudioDevicePropertyScopeInput) > 0 {
                inputs.append(["id": uid, "name": name, "deviceId": Int(devId)])
            }
            if channelCount(devId, scope: kAudioDevicePropertyScopeOutput) > 0 {
                outputs.append(["id": uid, "name": name, "deviceId": Int(devId)])
            }
        }
        return ["inputs": inputs, "outputs": outputs, "runningAudioApps": []]
    }

    public func probeActivity() -> [String: Any] {
        let defaultInput = defaultDeviceId(selector: kAudioHardwarePropertyDefaultInputDevice)
        let defaultOutput = defaultDeviceId(selector: kAudioHardwarePropertyDefaultOutputDevice)
        let micActive = defaultInput.map(isDeviceRunningSomewhere) ?? false
        let outputActive = defaultOutput.map(isDeviceRunningSomewhere) ?? false
        return [
            "micActive": micActive,
            "systemOutputActive": outputActive,
            "activeAppPids": [],
            "activeAppNames": [],
        ]
    }

    private func defaultDeviceId(selector: AudioObjectPropertySelector) -> AudioDeviceID? {
        var address = AudioObjectPropertyAddress(
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var devId: AudioDeviceID = 0
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &devId) == noErr else {
            return nil
        }
        return devId
    }

    private func isDeviceRunningSomewhere(_ devId: AudioDeviceID) -> Bool {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceIsRunningSomewhere,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var running: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(devId, &address, 0, nil, &size, &running) == noErr else {
            return false
        }
        return running != 0
    }

    private func deviceName(_ devId: AudioDeviceID) -> String? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceNameCFString,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var cfStr: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(devId, &address, 0, nil, &size, &cfStr) == noErr else {
            return nil
        }
        return cfStr?.takeUnretainedValue() as String?
    }

    private func deviceUID(_ devId: AudioDeviceID) -> String? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceUID,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var cfStr: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(devId, &address, 0, nil, &size, &cfStr) == noErr else {
            return nil
        }
        return cfStr?.takeUnretainedValue() as String?
    }

    private func channelCount(_ devId: AudioDeviceID, scope: AudioObjectPropertyScope) -> Int {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration,
            mScope: scope,
            mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(devId, &address, 0, nil, &size) == noErr, size > 0 else {
            return 0
        }
        let rawPtr = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { rawPtr.deallocate() }
        guard AudioObjectGetPropertyData(devId, &address, 0, nil, &size, rawPtr) == noErr else {
            return 0
        }
        let listPtr = rawPtr.assumingMemoryBound(to: AudioBufferList.self)
        let buffers = UnsafeMutableAudioBufferListPointer(listPtr)
        return buffers.reduce(0) { $0 + Int($1.mNumberChannels) }
    }
}
