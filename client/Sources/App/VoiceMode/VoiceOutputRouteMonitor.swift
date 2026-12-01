import CoreAudio
import Foundation

/// Reads the current default output route from CoreAudio without guessing. Only the built-in output is classified; every other device is `unknown`.
enum VoiceOutputRouteDetector {
    private static let builtInHeadphonesSource = fourCharacterCode("hdpn")
    private static let builtInSpeakerSource = fourCharacterCode("ispk")

    static func detectedRoute() -> VoiceOutputRoute {
        guard let device = defaultOutputDevice(),
              unsignedValue(device, selector: kAudioDevicePropertyTransportType, scope: kAudioObjectPropertyScopeGlobal) == kAudioDeviceTransportTypeBuiltIn,
              let source = unsignedValue(device, selector: kAudioDevicePropertyDataSource, scope: kAudioObjectPropertyScopeOutput) else {
            return .unknown
        }
        switch source {
        case builtInHeadphonesSource:
            return .headphones
        case builtInSpeakerSource:
            return .speaker
        default:
            return .unknown
        }
    }

    static func fourCharacterCode(_ text: String) -> UInt32 {
        text.utf8.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    }

    private static func defaultOutputDevice() -> AudioDeviceID? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var device = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device)
        return status == noErr && device != 0 ? device : nil
    }

    private static func unsignedValue(_ device: AudioDeviceID, selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope) -> UInt32? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
        var value = UInt32(0)
        var size = UInt32(MemoryLayout<UInt32>.size)
        let status = AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value)
        return status == noErr ? value : nil
    }
}

enum VoiceRouteOverride: String, CaseIterable {
    case automatic
    case headphones
    case speaker

    static let defaultsKey = "voiceMode.outputRouteOverride"

    static func stored(in defaults: UserDefaults = .standard) -> VoiceRouteOverride {
        defaults.string(forKey: defaultsKey).flatMap(VoiceRouteOverride.init(rawValue:)) ?? .automatic
    }

    static func store(_ value: VoiceRouteOverride, in defaults: UserDefaults = .standard) {
        defaults.set(value.rawValue, forKey: defaultsKey)
    }

    func effectiveRoute(detected: VoiceOutputRoute) -> VoiceOutputRoute {
        switch self {
        case .automatic: return detected
        case .headphones: return .headphones
        case .speaker: return .speaker
        }
    }
}

/// Polls the default output device every two seconds and reports the effective route when it changes. Polling avoids re-registering CoreAudio listeners every time the default device changes.
@MainActor
final class VoiceOutputRouteMonitor {
    private var task: Task<Void, Never>?
    private(set) var effectiveRoute: VoiceOutputRoute = .unknown
    var onChange: ((VoiceOutputRoute) -> Void)?

    func start() {
        stop()
        effectiveRoute = Self.currentEffectiveRoute()
        task = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard let self, !Task.isCancelled else { return }
                self.refresh()
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    func refresh() {
        let route = Self.currentEffectiveRoute()
        if route != effectiveRoute {
            effectiveRoute = route
            onChange?(route)
        }
    }

    static func currentEffectiveRoute() -> VoiceOutputRoute {
        VoiceRouteOverride.stored().effectiveRoute(detected: VoiceOutputRouteDetector.detectedRoute())
    }
}
