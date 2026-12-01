import AVFoundation
import XCTest
@testable import BasilClient

final class VoiceModeAudioAndRouteTests: XCTestCase {
    // MARK: Output route

    func testOverrideChoosesTheRouteAndAutomaticTrustsDetection() {
        XCTAssertEqual(VoiceRouteOverride.automatic.effectiveRoute(detected: .headphones), .headphones)
        XCTAssertEqual(VoiceRouteOverride.automatic.effectiveRoute(detected: .speaker), .speaker)
        XCTAssertEqual(VoiceRouteOverride.automatic.effectiveRoute(detected: .unknown), .unknown)
        XCTAssertEqual(VoiceRouteOverride.headphones.effectiveRoute(detected: .unknown), .headphones)
        XCTAssertEqual(VoiceRouteOverride.headphones.effectiveRoute(detected: .speaker), .headphones)
        XCTAssertEqual(VoiceRouteOverride.speaker.effectiveRoute(detected: .headphones), .speaker)
    }

    func testOverrideIsStoredUnderItsKeyAndFallsBackToAutomatic() throws {
        let suite = "voice-mode-route-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        XCTAssertEqual(VoiceRouteOverride.defaultsKey, "voiceMode.outputRouteOverride")
        XCTAssertEqual(VoiceRouteOverride.stored(in: defaults), .automatic)
        VoiceRouteOverride.store(.headphones, in: defaults)
        XCTAssertEqual(defaults.string(forKey: "voiceMode.outputRouteOverride"), "headphones")
        XCTAssertEqual(VoiceRouteOverride.stored(in: defaults), .headphones)
        defaults.set("loudspeaker", forKey: "voiceMode.outputRouteOverride")
        XCTAssertEqual(VoiceRouteOverride.stored(in: defaults), .automatic)
    }

    func testOverrideRawValuesMatchTheVoiceModePanelContract() {
        XCTAssertEqual(VoiceRouteOverride.allCases.map(\.rawValue), ["automatic", "headphones", "speaker"])
        XCTAssertEqual(VoiceOutputRoute.allCases.map(\.rawValue), ["headphones", "speaker", "unknown"])
    }

    @MainActor
    func testWindowStateSnapshotCarriesEveryFieldTheVoiceModePanelReads() {
        let snapshot = VoiceModeWindowController.shared.stateSnapshot()

        XCTAssertEqual(
            Set(snapshot.keys),
            ["phase", "phaseDetail", "enrollment", "enrollmentResult", "route", "routeOverride", "muted"]
        )
        XCTAssertEqual(snapshot["muted"] as? Bool, false)
        XCTAssertTrue(JSONSerialization.isValidJSONObject(snapshot))
    }

    @MainActor
    func testMuteIsIgnoredWhenNoVoiceModeSessionIsRunning() {
        let coordinator = VoiceModeCoordinator.shared
        XCTAssertFalse(coordinator.isRunning)
        coordinator.setMuted(true)
        XCTAssertFalse(coordinator.isMuted)
        XCTAssertEqual(VoiceModeWindowController.shared.stateSnapshot()["muted"] as? Bool, false)
    }

    func testFourCharacterCodesMatchCoreAudioDataSources() {
        XCTAssertEqual(VoiceOutputRouteDetector.fourCharacterCode("hdpn"), 0x6864_706E)
        XCTAssertEqual(VoiceOutputRouteDetector.fourCharacterCode("ispk"), 0x6973_706B)
    }

    func testDetectionAlwaysReturnsAKnownRouteWithoutCrashing() {
        XCTAssertTrue(VoiceOutputRoute.allCases.contains(VoiceOutputRouteDetector.detectedRoute()))
    }

    // MARK: Thread-safe holders

    func testFrameSinkDeliversToTheCurrentHandlerOnly() {
        let sink = VoiceFrameSink()
        let received = LockedFrames()
        sink.send(Data([1]))
        sink.set { received.append($0) }
        sink.send(Data([2]))
        sink.set(nil)
        sink.send(Data([3]))
        XCTAssertEqual(received.all, [Data([2])])
    }

    func testLevelMeterReturnsTheLastValue() {
        let meter = VoiceLevelMeter()
        XCTAssertEqual(meter.level, 0)
        meter.update(0.4)
        meter.update(0.7)
        XCTAssertEqual(meter.level, 0.7, accuracy: 0.000_001)
    }

    func testLevelMeterThrottlesTheHandlerAndAlwaysPassesTheFallToSilence() {
        let meter = VoiceLevelMeter()
        let received = LockedLevels()
        let step = VoiceLevelMeter.emitIntervalNanoseconds
        meter.update(0.5, nowNanoseconds: 0)
        meter.setHandler { received.append($0) }
        meter.update(0.5, nowNanoseconds: 1_000)
        meter.update(0.6, nowNanoseconds: 1_000 + step / 2)
        meter.update(0.7, nowNanoseconds: 1_000 + step)
        meter.update(0, nowNanoseconds: 1_000 + step + 10)
        meter.update(0, nowNanoseconds: 1_000 + step + 20)
        meter.setHandler(nil)
        meter.update(0.9, nowNanoseconds: 1_000 + step * 10)
        XCTAssertEqual(received.all, [0.5, 0.7, 0])
        XCTAssertEqual(meter.level, 0.9, accuracy: 0.000_001)
    }

    // MARK: Capture conversion

    private final class LockedLevels: @unchecked Sendable {
        private let lock = NSLock()
        private var levels: [Float] = []

        func append(_ level: Float) {
            lock.lock()
            levels.append(level)
            lock.unlock()
        }

        var all: [Float] {
            lock.lock()
            defer { lock.unlock() }
            return levels
        }
    }

    private final class LockedFrames: @unchecked Sendable {
        private let lock = NSLock()
        private var frames: [Data] = []

        func append(_ frame: Data) {
            lock.lock()
            frames.append(frame)
            lock.unlock()
        }

        var all: [Data] {
            lock.lock()
            defer { lock.unlock() }
            return frames
        }
    }

    private func makeBuffer(sampleRate: Double, channels: AVAudioChannelCount, frames: Int, fill: (Int, Int) -> Float) throws -> AVAudioPCMBuffer {
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: channels, interleaved: false))
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)))
        buffer.frameLength = AVAudioFrameCount(frames)
        let data = try XCTUnwrap(buffer.floatChannelData)
        for channel in 0..<Int(channels) {
            for index in 0..<frames {
                data[channel][index] = fill(channel, index)
            }
        }
        return buffer
    }

    private func samples(in frame: Data) -> [Int16] {
        let bytes = [UInt8](frame.dropFirst())
        var result: [Int16] = []
        var index = 0
        while index + 1 < bytes.count {
            result.append(Int16(bitPattern: UInt16(bytes[index]) | (UInt16(bytes[index + 1]) << 8)))
            index += 2
        }
        return result
    }

    func testMatchingFormatProducesWholeFramesAndKeepsTheRemainderForTheNextBuffer() throws {
        let converter = VoiceCaptureConverter()
        let first = converter.process(try makeBuffer(sampleRate: 16000, channels: 1, frames: 3200) { _, _ in 0.5 })
        XCTAssertEqual(first.frames.count, 2)
        for frame in first.frames {
            XCTAssertEqual(frame.count, 1 + VoiceModeProtocol.clientFrameSamples * 2)
            XCTAssertEqual(frame.first, VoiceModeProtocol.clientAudioTag)
            XCTAssertTrue(samples(in: frame).allSatisfy { $0 == 16384 })
        }
        XCTAssertGreaterThan(first.level, 0.9)
        let second = converter.process(try makeBuffer(sampleRate: 16000, channels: 1, frames: 640) { _, _ in 0.5 })
        XCTAssertEqual(second.frames.count, 1)
    }

    func testSilenceHasZeroLevelAndAnEmptyBufferProducesNothing() throws {
        let converter = VoiceCaptureConverter()
        let silent = converter.process(try makeBuffer(sampleRate: 16000, channels: 1, frames: 1280) { _, _ in 0 })
        XCTAssertEqual(silent.frames.count, 1)
        XCTAssertEqual(silent.level, 0)
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false))
        let empty = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16))
        let result = converter.process(empty)
        XCTAssertTrue(result.frames.isEmpty)
        XCTAssertEqual(result.level, 0)
    }

    func testNonFloatBuffersAreRejectedWithoutFrames() throws {
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true))
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1280))
        buffer.frameLength = 1280
        let result = VoiceCaptureConverter().process(buffer)
        XCTAssertTrue(result.frames.isEmpty)
        XCTAssertEqual(result.level, 0)
    }

    func testOnlyChannelZeroIsUsed() throws {
        let left = VoiceCaptureConverter().process(try makeBuffer(sampleRate: 16000, channels: 2, frames: 1280) { channel, _ in channel == 0 ? 0.5 : 0 })
        let right = VoiceCaptureConverter().process(try makeBuffer(sampleRate: 16000, channels: 2, frames: 1280) { channel, _ in channel == 0 ? 0 : 0.5 })
        XCTAssertGreaterThan(left.level, 0.9)
        XCTAssertEqual(right.level, 0)
    }

    func testStereoAtFortyEightKilohertzIsResampledToSixteenKilohertzFrames() throws {
        let converter = VoiceCaptureConverter()
        var totalFrames = 0
        for _ in 0..<10 {
            let buffer = try makeBuffer(sampleRate: 48000, channels: 2, frames: 4800) { _, index in Float(sin(Double(index) * 0.05)) * 0.5 }
            totalFrames += converter.process(buffer).frames.count
        }
        // One second of input is 16000 samples, which is 12 whole frames of 1280; allow for converter priming.
        XCTAssertGreaterThanOrEqual(totalFrames, 10)
        XCTAssertLessThanOrEqual(totalFrames, 13)
    }
}
