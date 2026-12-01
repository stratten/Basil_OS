import XCTest
@testable import BasilClient

final class VoiceModeProtocolTests: XCTestCase {
    // MARK: Client messages

    func testHelloCarriesTheProtocolVersionAndTheOutputRouteKeyTheBackendReads() {
        XCTAssertEqual(
            VoiceClientMessage.hello(route: .headphones).encoded(),
            #"{"output_route":"headphones","protocol":1,"type":"hello"}"#
        )
    }

    func testOutputRouteMessageUsesTheRouteKey() {
        XCTAssertEqual(VoiceClientMessage.outputRoute(.speaker).encoded(), #"{"route":"speaker","type":"output_route"}"#)
    }

    func testPlaybackMessagesCarryTheSpeechIdentifier() {
        XCTAssertEqual(VoiceClientMessage.playbackStarted(7).encoded(), #"{"speech_id":7,"type":"playback_started"}"#)
        XCTAssertEqual(VoiceClientMessage.playbackIdle(4_000_000_000).encoded(), #"{"speech_id":4000000000,"type":"playback_idle"}"#)
    }

    func testControlMessagesEncodeExactly() {
        XCTAssertEqual(VoiceClientMessage.suspend(reason: "meeting").encoded(), #"{"reason":"meeting","type":"suspend"}"#)
        XCTAssertEqual(VoiceClientMessage.resume.encoded(), #"{"type":"resume"}"#)
        XCTAssertEqual(VoiceClientMessage.stop.encoded(), #"{"type":"stop"}"#)
        XCTAssertEqual(VoiceClientMessage.ping.encoded(), #"{"type":"ping"}"#)
    }

    func testSuspendReasonWithQuotesAndNewlinesStaysValidJSON() throws {
        let encoded = VoiceClientMessage.suspend(reason: "a \"quoted\" reason\nwith a newline").encoded()
        let object = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(encoded.utf8)) as? [String: Any])
        XCTAssertEqual(object["reason"] as? String, "a \"quoted\" reason\nwith a newline")
    }

    func testRouteRawValuesMatchTheBackendVocabulary() {
        XCTAssertEqual(VoiceOutputRoute.allCases.map(\.rawValue).sorted(), ["headphones", "speaker", "unknown"])
    }

    // MARK: Server events

    func testReadyDecodesAndFillsDefaultsForMissingKeys() {
        let full = #"{"type": "ready", "protocol": 1, "mode": "session", "entry_mode": "ambient", "voice": "af_heart"}"#
        XCTAssertEqual(VoiceServerEvent.decode(full), .ready(mode: "session", entryMode: "ambient", voice: "af_heart"))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "ready"}"#), .ready(mode: "session", entryMode: "wake_word", voice: ""))
    }

    func testStateDecodesEveryServerStateAndRejectsUnknownOnes() {
        for state in ["idle", "engaged", "thinking", "speaking", "suspended"] {
            XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "state", "state": "\#(state)"}"#), .state(VoiceServerState(rawValue: state)!))
        }
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "state", "state": "dreaming"}"#))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "state"}"#))
    }

    func testHeardAndEarconNeedTheirPayload() {
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "heard", "text": "what is the weather"}"#), .heard("what is the weather"))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "heard"}"#))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "earcon", "name": "listening"}"#), .earcon("listening"))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "earcon"}"#))
    }

    func testSpeechStartAndEndDecodeIdentifiersWithinTheUnsignedRange() {
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "speech_start", "speech_id": 12, "text": "Hello."}"#), .speechStart(id: 12, text: "Hello."))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "speech_start", "speech_id": 12}"#), .speechStart(id: 12, text: ""))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "speech_end", "speech_id": 4294967295}"#), .speechEnd(id: 4_294_967_295))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "speech_end", "speech_id": 4294967296}"#))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "speech_end", "speech_id": -1}"#))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "speech_end"}"#))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "speech_start", "text": "no id"}"#))
    }

    func testStopPlaybackNeedsNoPayload() {
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "stop_playback"}"#), .stopPlayback)
    }

    func testEnrollmentEventsDecode() {
        let progress = #"{"type": "enrollment_progress", "seconds": 6.5, "segments": 2, "target_seconds": 20.0, "prompt": "Read this."}"#
        XCTAssertEqual(
            VoiceServerEvent.decode(progress),
            .enrollmentProgress(VoiceEnrollmentProgress(seconds: 6.5, segments: 2, targetSeconds: 20, prompt: "Read this."))
        )
        XCTAssertEqual(
            VoiceServerEvent.decode(#"{"type": "enrollment_progress", "seconds": 0, "segments": 0}"#),
            .enrollmentProgress(VoiceEnrollmentProgress(seconds: 0, segments: 0, targetSeconds: 20, prompt: ""))
        )
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "enrollment_progress", "segments": 1}"#))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "enrollment_complete", "seconds": 24.0, "segments": 4}"#), .enrollmentComplete(seconds: 24, segments: 4))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "enrollment_complete", "seconds": 24.0}"#))
    }

    func testErrorAndClosedDecodeWithDefaults() {
        let error = #"{"type": "error", "code": "pack_missing", "message": "The Voice Mode download is not installed."}"#
        XCTAssertEqual(VoiceServerEvent.decode(error), .error(code: "pack_missing", message: "The Voice Mode download is not installed."))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "error"}"#), .error(code: "unknown", message: "Voice Mode reported an error."))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "closed", "reason": "client_stopped"}"#), .closed(reason: "client_stopped"))
        XCTAssertEqual(VoiceServerEvent.decode(#"{"type": "closed"}"#), .closed(reason: "unknown"))
    }

    func testUnknownMalformedAndNonObjectFramesAreIgnored() {
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": "from_the_future"}"#))
        XCTAssertNil(VoiceServerEvent.decode("not json"))
        XCTAssertNil(VoiceServerEvent.decode(""))
        XCTAssertNil(VoiceServerEvent.decode("[1, 2, 3]"))
        XCTAssertNil(VoiceServerEvent.decode(#"{"no_type": true}"#))
        XCTAssertNil(VoiceServerEvent.decode(#"{"type": 7}"#))
    }

    // MARK: Audio framing

    func testClientFrameIsATagFollowedByLittleEndianSamples() {
        let frame = VoiceAudioFraming.clientFrame(samples: [1, -2, 256])
        XCTAssertEqual([UInt8](frame), [0x01, 0x01, 0x00, 0xFE, 0xFF, 0x00, 0x01])
        XCTAssertEqual([UInt8](VoiceAudioFraming.clientFrame(samples: [])), [0x01])
    }

    func testServerFrameParsesTheLittleEndianIdentifierAndPayload() throws {
        let frame = Data([0x02, 0x04, 0x03, 0x02, 0x01, 0x01, 0x00, 0x02, 0x00])
        let parsed = try XCTUnwrap(VoiceAudioFraming.parseServerFrame(frame))
        XCTAssertEqual(parsed.speechID, 0x0102_0304)
        XCTAssertEqual([UInt8](parsed.pcm), [0x01, 0x00, 0x02, 0x00])
    }

    func testServerFramesWithTheWrongTagNoPayloadOrAnOddPayloadAreRejected() {
        XCTAssertNil(VoiceAudioFraming.parseServerFrame(Data([0x01, 0, 0, 0, 0, 0, 0])))
        XCTAssertNil(VoiceAudioFraming.parseServerFrame(Data([0x02, 0, 0, 0, 0])))
        XCTAssertNil(VoiceAudioFraming.parseServerFrame(Data([0x02, 0, 0, 0, 0, 0x01])))
        XCTAssertNil(VoiceAudioFraming.parseServerFrame(Data([0x02, 0, 0])))
        XCTAssertNil(VoiceAudioFraming.parseServerFrame(Data()))
    }

    func testSliceBackedDataIsParsedCorrectly() throws {
        let backing = Data([0xAA, 0xBB, 0x02, 0x09, 0x00, 0x00, 0x00, 0x05, 0x00])
        let parsed = try XCTUnwrap(VoiceAudioFraming.parseServerFrame(backing.dropFirst(2)))
        XCTAssertEqual(parsed.speechID, 9)
        XCTAssertEqual([UInt8](parsed.pcm), [0x05, 0x00])
    }

    // MARK: PCM conversion

    func testFloatToInt16ClampsAndRounds() {
        XCTAssertEqual(VoicePCM.int16(from: 0), 0)
        XCTAssertEqual(VoicePCM.int16(from: 1), 32767)
        XCTAssertEqual(VoicePCM.int16(from: -1), -32767)
        XCTAssertEqual(VoicePCM.int16(from: 2.5), 32767)
        XCTAssertEqual(VoicePCM.int16(from: -2.5), -32767)
        XCTAssertEqual(VoicePCM.int16(from: 0.5), 16384)
    }

    func testInt16ToFloatReadsLittleEndianAndIgnoresATrailingByte() {
        let floats = VoicePCM.floats(fromInt16LittleEndian: Data([0x00, 0x80, 0xFF, 0x7F, 0x00, 0x00, 0x99]))
        XCTAssertEqual(floats.count, 3)
        XCTAssertEqual(floats[0], -1, accuracy: 0.000_001)
        XCTAssertEqual(floats[1], 32767.0 / 32768.0, accuracy: 0.000_001)
        XCTAssertEqual(floats[2], 0, accuracy: 0.000_001)
        XCTAssertTrue(VoicePCM.floats(fromInt16LittleEndian: Data()).isEmpty)
    }

    func testSamplesSurviveAFloatToFrameAndBackRoundTrip() throws {
        let original: [Float] = [0, 0.25, -0.25, 0.9, -0.9]
        let frame = VoiceAudioFraming.clientFrame(samples: original.map(VoicePCM.int16(from:)))
        let restored = VoicePCM.floats(fromInt16LittleEndian: frame.dropFirst())
        XCTAssertEqual(restored.count, original.count)
        for (before, after) in zip(original, restored) {
            XCTAssertEqual(before, after, accuracy: 0.001)
        }
    }

    // MARK: Constants

    func testWireConstantsMatchTheContract() {
        XCTAssertEqual(VoiceModeProtocol.version, 1)
        XCTAssertEqual(VoiceModeProtocol.clientAudioTag, 0x01)
        XCTAssertEqual(VoiceModeProtocol.serverAudioTag, 0x02)
        XCTAssertEqual(VoiceModeProtocol.clientSampleRate, 16000)
        XCTAssertEqual(VoiceModeProtocol.serverSampleRate, 24000)
        XCTAssertEqual(VoiceModeProtocol.clientFrameSamples, 1280)
    }
}
