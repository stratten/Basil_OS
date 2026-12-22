import AudioToolbox
import AVFoundation
import Foundation

/// Records a `SystemAudioTap` into a WAV backup and delivers 16 kHz mono Float32 samples for streaming, ported from the client's `ProcessTapRecorder` and `SystemOutputTapRecorder`.
@available(macOS 14.2, *)
final class SystemAudioRecorder: @unchecked Sendable {
    let fileURL: URL
    let tap: SystemAudioTap
    private let queue = DispatchQueue(label: "com.basil.machelper.systemaudio", qos: .userInitiated)
    private let context: String
    private let maxPCMBufferCreationFailures = 5

    /// Called on the recorder's IO queue for every converted buffer.
    var onSamples: (@Sendable ([Float]) -> Void)?
    /// Called once when the selected-process tap stops yielding readable buffers.
    var onFailure: (@Sendable (String) -> Void)?

    private var currentFile: AVAudioFile?
    private var isRecording = false
    private var pcmBufferCreationFailureCount = 0
    private var hasReportedPCMBufferCreationFailure = false
    private let resampler = AudioStreamResampler()
    private let rateEstimator = AudioInputRateEstimator()

    init(fileURL: URL, tap: SystemAudioTap) {
        self.fileURL = fileURL
        self.tap = tap
        self.context = "SystemAudioRecorder(\(fileURL.lastPathComponent))"
    }

    /// Returns a backup WAV path in `directory` that does not overwrite an earlier segment of the same recording.
    static func backupFileURL(in directory: URL, baseName: String) -> URL {
        let timestamp = Int(Date.now.timeIntervalSince1970)
        let candidate = directory.appendingPathComponent("\(baseName)-\(timestamp).wav")
        guard FileManager.default.fileExists(atPath: candidate.path) else { return candidate }
        return directory.appendingPathComponent("\(baseName)-\(timestamp)-\(UUID().uuidString.prefix(8)).wav")
    }

    func start() throws {
        guard !isRecording else { return }
        guard var formatDescription = tap.tapStreamDescription,
              let tapFormat = AVAudioFormat(streamDescription: &formatDescription) else {
            switch tap.target {
            case .globalOutput: throw "Global system output tap stream description is unavailable"
            case .process: throw "Tap stream description not available"
            }
        }
        rateEstimator.reset(declaredSampleRate: tapFormat.sampleRate)
        let settings: [String: Any] = [
            AVFormatIDKey: formatDescription.mFormatID,
            AVSampleRateKey: tapFormat.sampleRate,
            AVNumberOfChannelsKey: tapFormat.channelCount,
        ]
        currentFile = try AVAudioFile(forWriting: fileURL, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        pcmBufferCreationFailureCount = 0
        hasReportedPCMBufferCreationFailure = false
        isRecording = true
        do {
            try tap.run(on: queue) { [weak self] _, inInputData, _, _, _ in
                self?.process(inputData: inInputData, tapFormat: tapFormat)
            }
        } catch {
            isRecording = false
            currentFile = nil
            throw error
        }
        DevLogger.shared.info("Recording started at \(fileURL.path)", context: context)
    }

    func stop() {
        queue.sync {
            guard isRecording else { return }
            isRecording = false
            currentFile = nil
        }
        tap.invalidate()
    }

    private func process(inputData: UnsafePointer<AudioBufferList>, tapFormat: AVAudioFormat) {
        guard isRecording else { return }
        guard let extraction = RawAudioBufferListExtractor.extractPCMBuffer(format: tapFormat, inputData: inputData) else {
            handlePCMBufferCreationFailure()
            return
        }
        if pcmBufferCreationFailureCount > 0 {
            pcmBufferCreationFailureCount = 0
            hasReportedPCMBufferCreationFailure = false
        }
        let buffer = extraction.pcmBuffer
        do {
            try currentFile?.write(from: buffer)
        } catch {
            DevLogger.shared.error("Failed to write audio buffer: \(error)", context: context)
        }
        let estimatedRate = rateEstimator.observe(frameCount: buffer.frameLength)
        let bufferForTranscription = estimatedRate != buffer.format.sampleRate
            ? (buffer.relabeled(sampleRate: estimatedRate) ?? buffer)
            : buffer
        guard let data = resampler.resampledData(from: bufferForTranscription), !data.isEmpty else { return }
        let samples = data.withUnsafeBytes { raw in Array(raw.bindMemory(to: Float.self)) }
        onSamples?(samples)
    }

    private func handlePCMBufferCreationFailure() {
        pcmBufferCreationFailureCount += 1
        guard case .process(_, let name) = tap.target,
              pcmBufferCreationFailureCount >= maxPCMBufferCreationFailures,
              !hasReportedPCMBufferCreationFailure else { return }
        hasReportedPCMBufferCreationFailure = true
        onFailure?("Could not read audio buffers from \(name).")
    }
}
