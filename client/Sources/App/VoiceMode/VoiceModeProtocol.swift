import Foundation

/// Wire constants and codecs for the `/voice-mode/ws` WebSocket. The contract is defined in `.cursor/plans/voice-mode/01-protocol-and-storage-contract.md`.
enum VoiceModeProtocol {
    static let version = 1
    static let clientAudioTag: UInt8 = 0x01
    static let serverAudioTag: UInt8 = 0x02
    static let clientSampleRate = 16000.0
    static let serverSampleRate = 24000.0
    static let clientFrameSamples = 1280
}

enum VoiceOutputRoute: String, CaseIterable {
    case headphones
    case speaker
    case unknown
}

enum VoiceServerState: String {
    case idle
    case engaged
    case thinking
    case speaking
    case suspended
}

struct VoiceEnrollmentProgress: Equatable {
    var seconds: Double
    var segments: Int
    var targetSeconds: Double
    var prompt: String
}

enum VoiceServerEvent: Equatable {
    case ready(mode: String, entryMode: String, voice: String)
    case state(VoiceServerState)
    case heard(String)
    case speechStart(id: UInt32, text: String)
    case speechEnd(id: UInt32)
    case stopPlayback
    case earcon(String)
    case enrollmentProgress(VoiceEnrollmentProgress)
    case enrollmentComplete(seconds: Double, segments: Int)
    case error(code: String, message: String)
    case closed(reason: String)

    /// Decodes one server text frame. Unknown or malformed frames return nil and are ignored by the session.
    static func decode(_ text: String) -> VoiceServerEvent? {
        guard let data = text.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = object["type"] as? String else {
            return nil
        }
        func unsigned32(_ key: String) -> UInt32? {
            guard let number = object[key] as? NSNumber else { return nil }
            return UInt32(exactly: number.int64Value)
        }
        func double(_ key: String) -> Double? {
            (object[key] as? NSNumber)?.doubleValue
        }
        func integer(_ key: String) -> Int? {
            (object[key] as? NSNumber)?.intValue
        }
        switch type {
        case "ready":
            return .ready(
                mode: object["mode"] as? String ?? "session",
                entryMode: object["entry_mode"] as? String ?? "wake_word",
                voice: object["voice"] as? String ?? ""
            )
        case "state":
            guard let raw = object["state"] as? String, let state = VoiceServerState(rawValue: raw) else { return nil }
            return .state(state)
        case "heard":
            guard let heard = object["text"] as? String else { return nil }
            return .heard(heard)
        case "speech_start":
            guard let identifier = unsigned32("speech_id") else { return nil }
            return .speechStart(id: identifier, text: object["text"] as? String ?? "")
        case "speech_end":
            guard let identifier = unsigned32("speech_id") else { return nil }
            return .speechEnd(id: identifier)
        case "stop_playback":
            return .stopPlayback
        case "earcon":
            guard let name = object["name"] as? String else { return nil }
            return .earcon(name)
        case "enrollment_progress":
            guard let seconds = double("seconds"), let segments = integer("segments") else { return nil }
            return .enrollmentProgress(VoiceEnrollmentProgress(
                seconds: seconds,
                segments: segments,
                targetSeconds: double("target_seconds") ?? 20,
                prompt: object["prompt"] as? String ?? ""
            ))
        case "enrollment_complete":
            guard let seconds = double("seconds"), let segments = integer("segments") else { return nil }
            return .enrollmentComplete(seconds: seconds, segments: segments)
        case "error":
            return .error(
                code: object["code"] as? String ?? "unknown",
                message: object["message"] as? String ?? "Voice Mode reported an error."
            )
        case "closed":
            return .closed(reason: object["reason"] as? String ?? "unknown")
        default:
            return nil
        }
    }
}

enum VoiceClientMessage {
    case hello(route: VoiceOutputRoute)
    case outputRoute(VoiceOutputRoute)
    case playbackStarted(UInt32)
    case playbackIdle(UInt32)
    case suspend(reason: String)
    case resume
    case stop
    case ping

    func encoded() -> String {
        var object: [String: Any]
        switch self {
        case .hello(let route):
            object = ["type": "hello", "protocol": VoiceModeProtocol.version, "output_route": route.rawValue]
        case .outputRoute(let route):
            object = ["type": "output_route", "route": route.rawValue]
        case .playbackStarted(let identifier):
            object = ["type": "playback_started", "speech_id": identifier]
        case .playbackIdle(let identifier):
            object = ["type": "playback_idle", "speech_id": identifier]
        case .suspend(let reason):
            object = ["type": "suspend", "reason": reason]
        case .resume:
            object = ["type": "resume"]
        case .stop:
            object = ["type": "stop"]
        case .ping:
            object = ["type": "ping"]
        }
        let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }
}

enum VoiceAudioFraming {
    /// One client audio frame: tag byte then little-endian Int16 samples.
    static func clientFrame(samples: [Int16]) -> Data {
        var data = Data(capacity: 1 + samples.count * 2)
        data.append(VoiceModeProtocol.clientAudioTag)
        for sample in samples {
            var little = sample.littleEndian
            withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
        }
        return data
    }

    /// One server audio frame: tag byte, little-endian uint32 speech id, then little-endian Int16 samples at 24 kHz.
    static func parseServerFrame(_ data: Data) -> (speechID: UInt32, pcm: Data)? {
        let bytes = [UInt8](data)
        guard bytes.count > 5, bytes[0] == VoiceModeProtocol.serverAudioTag, (bytes.count - 5) % 2 == 0 else {
            return nil
        }
        let identifier = UInt32(bytes[1]) | (UInt32(bytes[2]) << 8) | (UInt32(bytes[3]) << 16) | (UInt32(bytes[4]) << 24)
        return (identifier, Data(bytes[5...]))
    }
}

enum VoicePCM {
    static func int16(from sample: Float) -> Int16 {
        let clamped = max(-1, min(1, sample))
        return Int16((clamped * 32767).rounded())
    }

    static func floats(fromInt16LittleEndian data: Data) -> [Float] {
        let count = data.count / 2
        var result = [Float](repeating: 0, count: count)
        data.withUnsafeBytes { raw in
            for index in 0..<count {
                let value = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))
                result[index] = Float(value) / 32768
            }
        }
        return result
    }
}
