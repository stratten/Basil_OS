@preconcurrency import AVFoundation
import Foundation

/// Owns the microphone, echo cancellation, and speaker playback for Voice Mode. One instance per Voice Mode run; the coordinator restarts it on configuration changes.
@MainActor
final class VoiceAudioEngine {
    enum EngineError: LocalizedError {
        case microphoneDenied
        case engineFailed(String)

        var errorDescription: String? {
            switch self {
            case .microphoneDenied:
                return "Basil needs microphone access for Voice Mode. Allow it in System Settings under Privacy and Security, then start Voice Mode again."
            case .engineFailed(let detail):
                return detail
            }
        }
    }

    private struct PlaybackProgress {
        var scheduled = 0
        var finished = 0
        var ended = false
    }

    var onPlaybackStarted: ((UInt32) -> Void)?
    var onPlaybackIdle: ((UInt32) -> Void)?
    var onConfigurationChange: (() -> Void)?

    let levelMeter = VoiceLevelMeter()
    private(set) var isRunning = false

    /// Speech ids that have started or are queued but have not yet been reported idle. The coordinator reports these idle after an engine restart because the dropped audio will never finish.
    var pendingSpeechIDs: [UInt32] { Array(playback.keys) }

    private let frameSink = VoiceFrameSink()
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var tapInstalled = false
    private var converter = VoiceCaptureConverter()
    private var synthetic: ValidationSyntheticAudioCaptureSource?
    private var configurationObserver: NSObjectProtocol?
    private var playbackGeneration = 0
    private var playback: [UInt32: PlaybackProgress] = [:]
    private let playbackFormat = AVAudioFormat(
        commonFormat: .pcmFormatFloat32,
        sampleRate: VoiceModeProtocol.serverSampleRate,
        channels: 1,
        interleaved: false
    )!

    func setFrameHandler(_ handler: (@Sendable (Data) -> Void)?) {
        frameSink.set(handler)
    }

    /// True while the running engine has echo cancellation (voice processing) enabled.
    private(set) var echoCancellationActive = false

    func start() async throws {
        guard !isRunning else { return }
        let fixtureSource = ValidationSyntheticAudioCaptureSource.configuredForCurrentRuntime()
        if fixtureSource == nil {
            try await Self.requireMicrophonePermission()
        }

        guard fixtureSource == nil else {
            try startEngine(fixtureSource: fixtureSource, echoCancellation: false)
            return
        }
        do {
            try startEngine(fixtureSource: nil, echoCancellation: true)
        } catch EngineError.engineFailed(let detail) {
            // Voice processing can fail to initialize on some devices, for example Bluetooth headsets whose microphone and speaker run at different sample rates. Voice Mode still works without it.
            DevLogger.shared.warning("Voice Mode could not start with echo cancellation (\(detail)). Retrying without it.", context: "VoiceAudioEngine")
            do {
                try startEngine(fixtureSource: nil, echoCancellation: false)
            } catch EngineError.engineFailed(let fallbackDetail) {
                DevLogger.shared.error("Voice Mode could not start without echo cancellation either (\(fallbackDetail)).", context: "VoiceAudioEngine")
                throw EngineError.engineFailed("\(fallbackDetail) Echo cancellation was also tried first: \(detail)")
            }
        }
    }

    private func startEngine(fixtureSource: ValidationSyntheticAudioCaptureSource?, echoCancellation: Bool) throws {
        let newEngine = AVAudioEngine()
        let newPlayer = AVAudioPlayerNode()
        newEngine.attach(newPlayer)
        converter = VoiceCaptureConverter()
        let activeConverter = converter
        let sink = frameSink
        let meter = levelMeter

        if fixtureSource == nil {
            let input = newEngine.inputNode
            if echoCancellation {
                do {
                    try input.setVoiceProcessingEnabled(true)
                } catch {
                    throw EngineError.engineFailed("Echo cancellation could not be enabled: \(error.localizedDescription)")
                }
                if #available(macOS 14.0, *) {
                    input.voiceProcessingOtherAudioDuckingConfiguration = AVAudioVoiceProcessingOtherAudioDuckingConfiguration(
                        enableAdvancedDucking: false,
                        duckingLevel: .min
                    )
                }
            }
            let tapFormat = input.outputFormat(forBus: 0)
            guard tapFormat.sampleRate > 0, tapFormat.channelCount > 0 else {
                throw EngineError.engineFailed("No microphone input is available.")
            }
            input.installTap(onBus: 0, bufferSize: 2048, format: tapFormat) { buffer, _ in
                let result = activeConverter.process(buffer)
                meter.update(result.level)
                for frame in result.frames {
                    sink.send(frame)
                }
            }
            tapInstalled = true
        }

        newEngine.connect(newPlayer, to: newEngine.mainMixerNode, format: playbackFormat)
        newEngine.prepare()
        do {
            try newEngine.start()
        } catch {
            if tapInstalled {
                newEngine.inputNode.removeTap(onBus: 0)
                tapInstalled = false
            }
            let devices = fixtureSource == nil
                ? " (microphone \(Int(newEngine.inputNode.outputFormat(forBus: 0).sampleRate)) Hz, speakers \(Int(newEngine.outputNode.inputFormat(forBus: 0).sampleRate)) Hz, echo cancellation \(echoCancellation ? "on" : "off"))"
                : ""
            throw EngineError.engineFailed("The audio engine could not start: \(error.localizedDescription)\(devices)")
        }

        engine = newEngine
        player = newPlayer
        echoCancellationActive = echoCancellation
        isRunning = true
        configurationObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: newEngine,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.onConfigurationChange?()
            }
        }

        if let fixtureSource {
            synthetic = fixtureSource
            do {
                try fixtureSource.start { buffer, _ in
                    let result = activeConverter.process(buffer)
                    meter.update(result.level)
                    for frame in result.frames {
                        sink.send(frame)
                    }
                }
            } catch {
                stop()
                throw EngineError.engineFailed("The validation audio fixture could not be read: \(error.localizedDescription)")
            }
        }
    }

    func stop() {
        synthetic?.stop()
        synthetic = nil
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
        engine?.stop()
        player = nil
        engine = nil
        isRunning = false
        echoCancellationActive = false
        levelMeter.update(0)
    }

    /// Schedules 24 kHz Int16 little-endian PCM for one speech id.
    func enqueuePlayback(speechID: UInt32, pcm: Data) {
        guard let player, let engine, engine.isRunning else { return }
        let samples = VoicePCM.floats(fromInt16LittleEndian: pcm)
        guard !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: playbackFormat, frameCapacity: AVAudioFrameCount(samples.count)),
              let channel = buffer.floatChannelData else {
            return
        }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { pointer in
            if let base = pointer.baseAddress {
                channel[0].update(from: base, count: samples.count)
            }
        }
        var progress = playback[speechID] ?? PlaybackProgress()
        if progress.scheduled == 0 {
            onPlaybackStarted?(speechID)
        }
        progress.scheduled += 1
        playback[speechID] = progress
        let generation = playbackGeneration
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                self?.bufferFinished(speechID: speechID, generation: generation)
            }
        }
        if !player.isPlaying {
            player.play()
        }
    }

    /// The server sent `speech_end`: no more chunks for this id. A speech with no audio at all is idle immediately.
    func speechEnded(speechID: UInt32) {
        guard playback[speechID] != nil else {
            onPlaybackIdle?(speechID)
            return
        }
        playback[speechID]?.ended = true
        evaluateIdle(speechID: speechID)
    }

    /// Drops everything queued or playing. Callbacks from the dropped buffers are ignored through the generation counter.
    func stopPlayback() {
        playbackGeneration += 1
        playback.removeAll()
        player?.stop()
    }

    private func bufferFinished(speechID: UInt32, generation: Int) {
        guard generation == playbackGeneration else { return }
        playback[speechID]?.finished += 1
        evaluateIdle(speechID: speechID)
    }

    private func evaluateIdle(speechID: UInt32) {
        guard let progress = playback[speechID], progress.ended, progress.finished >= progress.scheduled else { return }
        playback[speechID] = nil
        onPlaybackIdle?(speechID)
    }

    private static func requireMicrophonePermission() async throws {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            if !granted { throw EngineError.microphoneDenied }
        default:
            throw EngineError.microphoneDenied
        }
    }
}
