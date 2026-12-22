@preconcurrency import AVFoundation
import CoreAudio
import Foundation

/// Owns the microphone, echo cancellation, and speaker playback for Voice Mode on behalf of the desktop host. Capture is converted to 16 kHz Int16 protocol frames here and pushed as notifications; the host relays them over the Voice Mode WebSocket and hands server speech back for playback. All engine state is confined to one serial queue because the helper's main thread is blocked reading stdin.
public final class VoiceModeAudioEngine: @unchecked Sendable {
    public typealias Emit = @Sendable (_ method: String, _ params: [String: Any]) -> Void

    public enum EngineError: LocalizedError {
        case engineFailed(String)

        public var errorDescription: String? {
            switch self {
            case .engineFailed(let detail): return detail
            }
        }
    }

    public struct StartResult {
        public var echoCancellation: Bool
        public var warning: String?
    }

    static let clientSampleRate = 16000.0
    static let serverSampleRate = 24000.0
    static let clientFrameSamples = 1280
    static let clientAudioTag: UInt8 = 0x01
    static let levelEmitIntervalNanoseconds: UInt64 = 66_000_000

    private struct PlaybackProgress {
        var scheduled = 0
        var finished = 0
        var ended = false
    }

    private let queue = DispatchQueue(label: "basil.voice-mode.engine")
    private let emit: Emit
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var tapInstalled = false
    private var configurationObserver: NSObjectProtocol?
    private var playbackGeneration = 0
    private var playback: [UInt32: PlaybackProgress] = [:]
    private let level = LevelThrottle()
    private let playbackFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: VoiceModeAudioEngine.serverSampleRate, channels: 1, interleaved: false)!

    public init(emit: @escaping Emit) {
        self.emit = emit
    }

    public var isRunning: Bool { queue.sync { engine != nil } }

    /// Starts capture and playback with echo cancellation, falling back to plain capture when voice processing cannot initialize, for example on Bluetooth headsets whose microphone and speaker run at different sample rates.
    public func start() throws -> StartResult {
        try queue.sync {
            if engine != nil { return StartResult(echoCancellation: true, warning: nil) }
            do {
                try startEngine(echoCancellation: true)
                return StartResult(echoCancellation: true, warning: nil)
            } catch EngineError.engineFailed(let detail) {
                do {
                    try startEngine(echoCancellation: false)
                    return StartResult(echoCancellation: false, warning: "Voice Mode could not start with echo cancellation (\(detail)). Retrying without it.")
                } catch EngineError.engineFailed(let fallbackDetail) {
                    throw EngineError.engineFailed("\(fallbackDetail) Echo cancellation was also tried first: \(detail)")
                }
            }
        }
    }

    /// Stops the engine and returns the speech ids that were scheduled but never reported idle, which the host reports idle itself because the dropped audio will never finish.
    @discardableResult
    public func stop() -> [UInt32] {
        queue.sync { stopLocked() }
    }

    /// Schedules 24 kHz Int16 little-endian PCM for one speech id.
    public func enqueuePlayback(speechID: UInt32, pcm: Data) {
        queue.async { [self] in
            guard let player, let engine, engine.isRunning else { return }
            let count = pcm.count / 2
            guard count > 0,
                  let buffer = AVAudioPCMBuffer(pcmFormat: playbackFormat, frameCapacity: AVAudioFrameCount(count)),
                  let channel = buffer.floatChannelData else { return }
            buffer.frameLength = AVAudioFrameCount(count)
            pcm.withUnsafeBytes { raw in
                for index in 0..<count {
                    channel[0][index] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32768
                }
            }
            var progress = playback[speechID] ?? PlaybackProgress()
            if progress.scheduled == 0 {
                emit("voice.playbackStarted", ["speechId": speechID])
            }
            progress.scheduled += 1
            playback[speechID] = progress
            let generation = playbackGeneration
            player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
                guard let self else { return }
                self.queue.async { [weak self] in self?.bufferFinished(speechID: speechID, generation: generation) }
            }
            if !player.isPlaying {
                player.play()
            }
        }
    }

    /// The server sent `speech_end`: no more chunks for this id. A speech with no audio at all is idle immediately.
    public func speechEnded(speechID: UInt32) {
        queue.async { [self] in
            guard playback[speechID] != nil else {
                emit("voice.playbackIdle", ["speechId": speechID])
                return
            }
            playback[speechID]?.ended = true
            evaluateIdle(speechID: speechID)
        }
    }

    /// Drops everything queued or playing. Callbacks from the dropped buffers are ignored through the generation counter.
    public func stopPlayback() {
        queue.async { [self] in
            playbackGeneration += 1
            playback.removeAll()
            player?.stop()
        }
    }

    // MARK: - Engine

    private func startEngine(echoCancellation: Bool) throws {
        let newEngine = AVAudioEngine()
        let newPlayer = AVAudioPlayerNode()
        newEngine.attach(newPlayer)
        let input = newEngine.inputNode
        if echoCancellation {
            do {
                try input.setVoiceProcessingEnabled(true)
            } catch {
                throw EngineError.engineFailed("Echo cancellation could not be enabled: \(error.localizedDescription)")
            }
            input.voiceProcessingOtherAudioDuckingConfiguration = AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
        }
        let tapFormat = input.outputFormat(forBus: 0)
        guard tapFormat.sampleRate > 0, tapFormat.channelCount > 0 else {
            throw EngineError.engineFailed("No microphone input is available.")
        }
        let converter = CaptureConverter()
        let emit = self.emit
        let level = self.level
        input.installTap(onBus: 0, bufferSize: 2048, format: tapFormat) { buffer, _ in
            let result = converter.process(buffer)
            if level.shouldEmit(result.level) {
                emit("voice.level", ["level": Double(result.level)])
            }
            for frame in result.frames {
                emit("voice.frame", ["data": frame.base64EncodedString()])
            }
        }
        tapInstalled = true
        newEngine.connect(newPlayer, to: newEngine.mainMixerNode, format: playbackFormat)
        newEngine.prepare()
        do {
            try newEngine.start()
        } catch {
            newEngine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
            let devices = " (microphone \(Int(newEngine.inputNode.outputFormat(forBus: 0).sampleRate)) Hz, speakers \(Int(newEngine.outputNode.inputFormat(forBus: 0).sampleRate)) Hz, echo cancellation \(echoCancellation ? "on" : "off"))"
            throw EngineError.engineFailed("The audio engine could not start: \(error.localizedDescription)\(devices)")
        }
        engine = newEngine
        player = newPlayer
        configurationObserver = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: newEngine, queue: nil) { [emit] _ in
            emit("voice.configurationChanged", [:])
        }
    }

    private func stopLocked() -> [UInt32] {
        let pending = Array(playback.keys)
        if let observer = configurationObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        configurationObserver = nil
        playbackGeneration += 1
        playback.removeAll()
        player?.stop()
        if tapInstalled, let engine {
            engine.inputNode.removeTap(onBus: 0)
        }
        tapInstalled = false
        let wasRunning = engine != nil
        engine?.stop()
        player = nil
        engine = nil
        if wasRunning {
            level.reset()
            emit("voice.level", ["level": 0.0])
        }
        return pending
    }

    private func bufferFinished(speechID: UInt32, generation: Int) {
        guard generation == playbackGeneration else { return }
        playback[speechID]?.finished += 1
        evaluateIdle(speechID: speechID)
    }

    private func evaluateIdle(speechID: UInt32) {
        guard let progress = playback[speechID], progress.ended, progress.finished >= progress.scheduled else { return }
        playback[speechID] = nil
        emit("voice.playbackIdle", ["speechId": speechID])
    }

    // MARK: - Output route

    /// Reads the current default output route from CoreAudio without guessing. Only the built-in output is classified; every other device is `unknown`.
    public static func detectedOutputRoute() -> String {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var device = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr, device != 0,
              unsignedValue(device, selector: kAudioDevicePropertyTransportType, scope: kAudioObjectPropertyScopeGlobal) == kAudioDeviceTransportTypeBuiltIn,
              let source = unsignedValue(device, selector: kAudioDevicePropertyDataSource, scope: kAudioObjectPropertyScopeOutput) else {
            return "unknown"
        }
        switch source {
        case fourCharacterCode("hdpn"): return "headphones"
        case fourCharacterCode("ispk"): return "speaker"
        default: return "unknown"
        }
    }

    static func fourCharacterCode(_ text: String) -> UInt32 {
        text.utf8.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    }

    private static func unsignedValue(_ device: AudioDeviceID, selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope) -> UInt32? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
        var value = UInt32(0)
        var size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr ? value : nil
    }
}

/// Converts microphone buffers to protocol frames: tag byte then 1280 little-endian Int16 samples at 16 kHz. Used only from the audio tap thread.
final class CaptureConverter: @unchecked Sendable {
    private let resampler = AudioStreamResampler(sampleRate: VoiceModeAudioEngine.clientSampleRate, channels: 1)
    private var pending: [Int16] = []

    func process(_ buffer: AVAudioPCMBuffer) -> (frames: [Data], level: Float) {
        guard buffer.format.commonFormat == .pcmFormatFloat32, buffer.frameLength > 0, let source = buffer.floatChannelData,
              let monoFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: buffer.format.sampleRate, channels: 1, interleaved: false),
              let mono = AVAudioPCMBuffer(pcmFormat: monoFormat, frameCapacity: buffer.frameLength),
              let destination = mono.floatChannelData else {
            return ([], 0)
        }
        mono.frameLength = buffer.frameLength
        destination[0].update(from: source[0], count: Int(buffer.frameLength))
        guard let floatData = resampler.resampledData(from: mono), !floatData.isEmpty else { return ([], 0) }
        let count = floatData.count / MemoryLayout<Float>.size
        var sumOfSquares: Float = 0
        floatData.withUnsafeBytes { raw in
            for index in 0..<count {
                let sample = raw.loadUnaligned(fromByteOffset: index * MemoryLayout<Float>.size, as: Float.self)
                sumOfSquares += sample * sample
                pending.append(Int16((max(-1, min(1, sample)) * 32767).rounded()))
            }
        }
        var frames: [Data] = []
        let frameSamples = VoiceModeAudioEngine.clientFrameSamples
        while pending.count >= frameSamples {
            var data = Data(capacity: 1 + frameSamples * 2)
            data.append(VoiceModeAudioEngine.clientAudioTag)
            for sample in pending.prefix(frameSamples) {
                var little = sample.littleEndian
                withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
            }
            frames.append(data)
            pending.removeFirst(frameSamples)
        }
        let rms = count > 0 ? (sumOfSquares / Float(count)).squareRoot() : 0
        return (frames, min(1, rms * 4))
    }
}

/// Throttles the pushed input level to about 15 times a second. A fall to silence is always passed on, so the meter never stays high after capture stops.
final class LevelThrottle: @unchecked Sendable {
    private let lock = NSLock()
    private var lastEmitNanoseconds: UInt64?
    private var lastEmittedLevel: Float = 0

    func shouldEmit(_ level: Float, nowNanoseconds: UInt64 = DispatchTime.now().uptimeNanoseconds) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let elapsedEnough = lastEmitNanoseconds.map { nowNanoseconds &- $0 >= VoiceModeAudioEngine.levelEmitIntervalNanoseconds } ?? true
        let silenceEdge = level == 0 && lastEmittedLevel != 0
        guard elapsedEnough || silenceEdge else { return false }
        lastEmitNanoseconds = nowNanoseconds
        lastEmittedLevel = level
        return true
    }

    func reset() {
        lock.lock()
        lastEmitNanoseconds = nil
        lastEmittedLevel = 0
        lock.unlock()
    }
}
