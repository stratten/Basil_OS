@preconcurrency import AVFoundation
import XCTest
@testable import BasilMacHelperCore

final class VoiceModeAudioEngineTests: XCTestCase {
    func testConverterEmitsTaggedLittleEndianFramesAndKeepsTheRemainder() throws {
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false))
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 2000))
        buffer.frameLength = 2000
        for index in 0..<2000 { buffer.floatChannelData![0][index] = index == 0 ? 0.5 : 0 }
        let converter = CaptureConverter()
        let first = converter.process(buffer)
        XCTAssertEqual(first.frames.count, 1)
        let frame = first.frames[0]
        XCTAssertEqual(frame.count, 1 + 1280 * 2)
        XCTAssertEqual(frame[0], 0x01)
        XCTAssertEqual(Int16(littleEndian: frame.subdata(in: 1..<3).withUnsafeBytes { $0.loadUnaligned(as: Int16.self) }), 16384)
        XCTAssertGreaterThan(first.level, 0)
        let second = converter.process(buffer)
        XCTAssertEqual(second.frames.count, 2, "the 720 samples left over from the first buffer join the next one")
    }

    func testLevelThrottleAllowsAboutFifteenPerSecondAndAlwaysPassesSilence() {
        let throttle = LevelThrottle()
        XCTAssertTrue(throttle.shouldEmit(0.4, nowNanoseconds: 1_000_000_000))
        XCTAssertFalse(throttle.shouldEmit(0.5, nowNanoseconds: 1_010_000_000))
        XCTAssertTrue(throttle.shouldEmit(0, nowNanoseconds: 1_020_000_000))
        XCTAssertFalse(throttle.shouldEmit(0, nowNanoseconds: 1_030_000_000))
        XCTAssertTrue(throttle.shouldEmit(0.2, nowNanoseconds: 1_100_000_000))
    }

    func testFourCharacterCodes() {
        XCTAssertEqual(VoiceModeAudioEngine.fourCharacterCode("ispk"), 0x6973_706B)
        XCTAssertEqual(VoiceModeAudioEngine.fourCharacterCode("hdpn"), 0x6864_706E)
    }
}
