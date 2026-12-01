@preconcurrency import AVFoundation
import Foundation

struct VoiceCaptureResult {
    var frames: [Data]
    var level: Float
}

/// Converts microphone buffers to protocol frames. Single-context use only: the audio tap in real capture, the main actor for the validation fixture.
final class VoiceCaptureConverter {
    private let resampler = AudioStreamResampler(sampleRate: VoiceModeProtocol.clientSampleRate, channels: 1)
    private var pending: [Int16] = []

    func process(_ buffer: AVAudioPCMBuffer) -> VoiceCaptureResult {
        guard let mono = Self.channelZero(of: buffer),
              let floatData = resampler.resampledData(from: mono),
              !floatData.isEmpty else {
            return VoiceCaptureResult(frames: [], level: 0)
        }
        let count = floatData.count / MemoryLayout<Float>.size
        var sumOfSquares: Float = 0
        floatData.withUnsafeBytes { raw in
            for index in 0..<count {
                let sample = raw.loadUnaligned(fromByteOffset: index * MemoryLayout<Float>.size, as: Float.self)
                sumOfSquares += sample * sample
                pending.append(VoicePCM.int16(from: sample))
            }
        }
        var frames: [Data] = []
        while pending.count >= VoiceModeProtocol.clientFrameSamples {
            frames.append(VoiceAudioFraming.clientFrame(samples: Array(pending.prefix(VoiceModeProtocol.clientFrameSamples))))
            pending.removeFirst(VoiceModeProtocol.clientFrameSamples)
        }
        let rms = count > 0 ? (sumOfSquares / Float(count)).squareRoot() : 0
        return VoiceCaptureResult(frames: frames, level: min(1, rms * 4))
    }

    /// Extracts channel 0 as a mono float32 buffer. Tap and file buffers from AVAudioEngine and AVAudioFile are non-interleaved float32.
    static func channelZero(of buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard buffer.format.commonFormat == .pcmFormatFloat32,
              buffer.frameLength > 0,
              let source = buffer.floatChannelData,
              let monoFormat = AVAudioFormat(
                  commonFormat: .pcmFormatFloat32,
                  sampleRate: buffer.format.sampleRate,
                  channels: 1,
                  interleaved: false
              ),
              let mono = AVAudioPCMBuffer(pcmFormat: monoFormat, frameCapacity: buffer.frameLength),
              let destination = mono.floatChannelData else {
            return nil
        }
        mono.frameLength = buffer.frameLength
        destination[0].update(from: source[0], count: Int(buffer.frameLength))
        return mono
    }
}

/// Thread-safe holder for the frame callback so the audio thread never touches main-actor state.
final class VoiceFrameSink: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: (@Sendable (Data) -> Void)?

    func set(_ handler: (@Sendable (Data) -> Void)?) {
        lock.lock()
        self.handler = handler
        lock.unlock()
    }

    func send(_ frame: Data) {
        lock.lock()
        let current = handler
        lock.unlock()
        current?(frame)
    }
}

/// Thread-safe input level, written by the audio thread. It also hands the level to one optional handler, throttled to about 15 times a second, so the Voice Mode window receives the meter as a pushed event and never polls for it.
final class VoiceLevelMeter: @unchecked Sendable {
    /// The shortest gap between two handler calls, about 15 Hz.
    static let emitIntervalNanoseconds: UInt64 = 66_000_000

    private let lock = NSLock()
    private var stored: Float = 0
    private var handler: (@Sendable (Float) -> Void)?
    private var lastEmitNanoseconds: UInt64?
    private var lastEmittedLevel: Float = 0

    /// Sets or clears the handler. The handler runs on the audio thread, so it must only hand the level to another queue.
    func setHandler(_ newHandler: (@Sendable (Float) -> Void)?) {
        lock.lock()
        handler = newHandler
        lastEmitNanoseconds = nil
        lock.unlock()
    }

    /// Stores the level and passes it to the handler when the throttle allows. A fall to silence is always passed on, so the meter never stays high after capture stops.
    func update(_ level: Float, nowNanoseconds: UInt64 = DispatchTime.now().uptimeNanoseconds) {
        lock.lock()
        stored = level
        let current = handler
        let elapsedEnough = lastEmitNanoseconds.map { nowNanoseconds &- $0 >= Self.emitIntervalNanoseconds } ?? true
        let silenceEdge = level == 0 && lastEmittedLevel != 0
        let shouldEmit = current != nil && (elapsedEnough || silenceEdge)
        if shouldEmit {
            lastEmitNanoseconds = nowNanoseconds
            lastEmittedLevel = level
        }
        lock.unlock()
        if shouldEmit {
            current?(level)
        }
    }

    var level: Float {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }
}
