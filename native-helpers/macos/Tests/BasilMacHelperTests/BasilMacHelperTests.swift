import Foundation
import XCTest
@testable import BasilMacHelperCore

final class BasilMacHelperTests: XCTestCase {
    func testSharedHotkeyFsmVectors() throws {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let vectorPath = packageRoot
            .deletingLastPathComponent()
            .appendingPathComponent("shared-test-vectors/hotkey_fsm_cases.json")
        let data = try Data(contentsOf: vectorPath)
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])

        let doublePressCases = try XCTUnwrap(root["double_press_cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(doublePressCases.count, 6)

        for testCase in doublePressCases {
            let name = try XCTUnwrap(testCase["name"] as? String)
            let thresholdMs = Int64((testCase["threshold_ms"] as? NSNumber)?.int64Value ?? 300)
            let events = try XCTUnwrap(testCase["events"] as? [[String: Any]])
            let expected = try XCTUnwrap(testCase["expected_triggers"] as? [[String: Any]])

            var fsm = DoublePressFsm(defaultThresholdMs: thresholdMs)
            var actual: [[String: Any]] = []
            for ev in events {
                let kind = try XCTUnwrap(ev["kind"] as? String)
                let modRaw = try XCTUnwrap(ev["modifier"] as? String)
                let mod = try XCTUnwrap(HelperModifierKey.from(modRaw))
                let ts = Int64((ev["ts_ms"] as? NSNumber)?.int64Value ?? 0)
                if kind == "down", let out = fsm.handleKeyDown(modifier: mod, timestampMs: ts) {
                    if case .doublePress(let m, let t) = out {
                        actual.append(["event": "double_press", "modifier": m.rawValue, "ts_ms": t])
                    }
                } else if kind == "up", let out = fsm.handleKeyUp(modifier: mod, timestampMs: ts) {
                    if case .release(let m, let hold) = out {
                        actual.append(["event": "release", "modifier": m.rawValue, "hold_ms": hold])
                    }
                }
            }

            XCTAssertEqual(actual.count, expected.count, "Mismatch count in case \(name)")
            for (lhs, rhs) in zip(actual, expected) {
                XCTAssertEqual(lhs["event"] as? String, rhs["event"] as? String, "Case \(name)")
                XCTAssertEqual(lhs["modifier"] as? String, rhs["modifier"] as? String, "Case \(name)")
                if let expTs = (rhs["ts_ms"] as? NSNumber)?.int64Value {
                    XCTAssertEqual(lhs["ts_ms"] as? Int64, expTs, "Case \(name)")
                }
                if let expHold = (rhs["hold_ms"] as? NSNumber)?.int64Value {
                    XCTAssertEqual(lhs["hold_ms"] as? Int64, expHold, "Case \(name)")
                }
            }
        }

        let gestureCases = try XCTUnwrap(root["gesture_state_cases"] as? [[String: Any]])
        for testCase in gestureCases {
            let name = try XCTUnwrap(testCase["name"] as? String)
            var gesture = TranscriptionGestureFsm()
            let pressState = try XCTUnwrap(HelperControllerState(rawValue: XCTUnwrap(testCase["press_state"] as? String)))
            let pressAction = gesture.acceptPress(controllerState: pressState)
            let expectedPress = try XCTUnwrap(testCase["expected_press"] as? String)
            switch pressAction {
            case .start: XCTAssertEqual(expectedPress, "start", "Case \(name)")
            case .cancelStartup: XCTAssertEqual(expectedPress, "cancel_startup", "Case \(name)")
            case .stopRecording: XCTAssertEqual(expectedPress, "stop_recording", "Case \(name)")
            case .none: XCTAssertEqual(expectedPress, "none", "Case \(name)")
            }

            let releaseState = try XCTUnwrap(HelperControllerState(rawValue: XCTUnwrap(testCase["release_state"] as? String)))
            let releaseAction = gesture.release(
                holdDurationMs: Int64((testCase["release_hold_ms"] as? NSNumber)?.int64Value ?? 0),
                thresholdMs: Int64((testCase["release_threshold_ms"] as? NSNumber)?.int64Value ?? 400),
                pushToTalkEnabled: (testCase["push_to_talk_enabled"] as? Bool) ?? true,
                controllerState: releaseState
            )
            let expectedRelease = try XCTUnwrap(testCase["expected_release"] as? String)
            switch releaseAction {
            case .deferStop: XCTAssertEqual(expectedRelease, "defer_stop", "Case \(name)")
            case .stopRecording: XCTAssertEqual(expectedRelease, "stop_recording", "Case \(name)")
            case .none: XCTAssertEqual(expectedRelease, "none", "Case \(name)")
            }
        }
    }

    func testBinaryAudioFrameRoundTrip() throws {
        let frame = BinaryAudioFrame(
            streamId: 42,
            track: 1,
            channels: 2,
            sampleRateHz: 48_000,
            captureTimestampUs: 987_654_321,
            samples: [0.25, -0.5, 0.75, -1.0]
        )
        let encoded = frame.encode()
        XCTAssertEqual(encoded.count, BinaryAudioFrame.headerBytes + 16)
        let decoded = try BinaryAudioFrame.decode(encoded)
        XCTAssertEqual(decoded, frame)
    }

    func testThermalStateNamesAndRpc() throws {
        XCTAssertEqual(MacHelperRpcRouter.thermalStateName(.nominal), "nominal")
        XCTAssertEqual(MacHelperRpcRouter.thermalStateName(.fair), "fair")
        XCTAssertEqual(MacHelperRpcRouter.thermalStateName(.serious), "serious")
        XCTAssertEqual(MacHelperRpcRouter.thermalStateName(.critical), "critical")
        let router = MacHelperRpcRouter()
        let raw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":1,"method":"system.thermalState","params":{}}"#))
        let current = MacHelperRpcRouter.thermalStateName(ProcessInfo.processInfo.thermalState)
        XCTAssertTrue(raw.contains("\"state\":\"\(current)\""))
    }

    func testRpcHelloAndVaultRoundTrip() throws {
        let router = MacHelperRpcRouter()
        let helloRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":1,"method":"system.hello","params":{}}"#))
        XCTAssertTrue(helloRaw.contains("basil-native-helper/v1"))
        XCTAssertTrue(helloRaw.contains("\"platform\":\"darwin\""))

        _ = router.handleLine(#"{"jsonrpc":"2.0","id":2,"method":"vault.setItem","params":{"namespace":"test","key":"k1","value":"secret-v"}}"#)
        let getRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":3,"method":"vault.getItem","params":{"namespace":"test","key":"k1"}}"#))
        XCTAssertTrue(getRaw.contains("secret-v"))

        let missingRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":30,"method":"loginKeychain.read","params":{"key":"com.basil.mcpTokenVault"}}"#))
        XCTAssertTrue(missingRaw.contains("\"status\":\"missing\""))
        _ = router.handleLine(#"{"jsonrpc":"2.0","id":31,"method":"loginKeychain.write","params":{"key":"com.basil.mcpTokenVault","value":"{\"version\":2}"}}"#)
        let foundRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":32,"method":"loginKeychain.read","params":{"key":"com.basil.mcpTokenVault"}}"#))
        XCTAssertTrue(foundRaw.contains("\"status\":\"found\""))
        XCTAssertTrue(foundRaw.contains("version"))
        _ = router.handleLine(#"{"jsonrpc":"2.0","id":33,"method":"loginKeychain.delete","params":{"key":"com.basil.mcpTokenVault"}}"#)
        let deletedRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":34,"method":"loginKeychain.read","params":{"key":"com.basil.mcpTokenVault"}}"#))
        XCTAssertTrue(deletedRaw.contains("\"status\":\"missing\""))

        let appsRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":4,"method":"system.listInstalledApps","params":{}}"#))
        XCTAssertTrue(appsRaw.contains("\"apps\""))

        let audioRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":5,"method":"audio.listDevices","params":{}}"#))
        XCTAssertTrue(audioRaw.contains("\"inputs\""))
        XCTAssertTrue(audioRaw.contains("\"outputs\""))
    }

    func testHotkeyMonitorDoublePressChordAndCaptureNotifications() throws {
        final class Collector: @unchecked Sendable {
            private let lock = NSLock()
            var lines: [String] = []
            func append(_ line: String) {
                lock.lock()
                lines.append(line)
                lock.unlock()
            }
        }
        let collector = Collector()
        let router = MacHelperRpcRouter(useSystemKeychain: false, enableLiveHardware: false) { line in
            collector.append(line)
        }

        let cfg = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":10,"method":"hotkeys.configure","params":{"bindings":[{"id":"transcription","doublePressModifier":"option","thresholdMs":300},{"id":"agent_capture","keyCode":49,"modifiers":["command","shift"]}]}}"#))
        XCTAssertTrue(cfg.contains("\"transcription\""))
        XCTAssertTrue(cfg.contains("\"agent_capture\""))

        // Double-press Option triggers press + release JSON-RPC notifications
        router.hotkeyMonitor.handleFlagsChanged(currentModifiers: [.option], timestampMs: 1000)
        router.hotkeyMonitor.handleFlagsChanged(currentModifiers: [], timestampMs: 1050)
        router.hotkeyMonitor.handleFlagsChanged(currentModifiers: [.option], timestampMs: 1180)
        router.hotkeyMonitor.handleFlagsChanged(currentModifiers: [], timestampMs: 1700)

        // Chord trigger
        router.hotkeyMonitor.handleKeyDown(keyCode: 49, modifiers: [.command, .shift], timestampMs: 2000)

        // Capture mode captures next key and emits event.hotkeys.captured
        _ = router.handleLine(#"{"jsonrpc":"2.0","id":11,"method":"hotkeys.startCapture","params":{"bindingId":"voice_mode"}}"#)
        router.hotkeyMonitor.handleKeyDown(keyCode: 15, modifiers: [.command, .option], timestampMs: 2500)

        XCTAssertTrue(collector.lines.contains { $0.contains("event.hotkeys.triggered") && $0.contains("\"transcription\"") && $0.contains("\"press\"") })
        XCTAssertTrue(collector.lines.contains { $0.contains("event.hotkeys.triggered") && $0.contains("\"transcription\"") && $0.contains("\"release\"") })
        XCTAssertTrue(collector.lines.contains { $0.contains("event.hotkeys.triggered") && $0.contains("\"agent_capture\"") })
        XCTAssertTrue(collector.lines.contains { $0.contains("event.hotkeys.captured") && $0.contains("\"voice_mode\"") })
    }

    func testHotkeyMonitorChordReleaseReportsHoldAndIgnoresAutoRepeat() throws {
        final class Collector: @unchecked Sendable {
            private let lock = NSLock()
            var events: [[String: Any]] = []
            func append(_ params: [String: Any]) {
                lock.lock()
                events.append(params)
                lock.unlock()
            }
        }
        let collector = Collector()
        let monitor = MacHotkeyMonitor { method, params in
            if method == "event.hotkeys.triggered" { collector.append(params) }
        }
        monitor.configure(bindings: [["id": "transcribe_audio", "keyCode": 49, "modifiers": ["option"]]], startLiveTap: false)

        monitor.handleKeyDown(keyCode: 49, modifiers: [.option], timestampMs: 1_000)
        monitor.handleKeyDown(keyCode: 49, modifiers: [.option], timestampMs: 1_100, isRepeat: true)
        monitor.configure(bindings: [
            ["id": "transcribe_audio", "keyCode": 49, "modifiers": ["option"]],
            ["id": "cancel_recording", "keyCode": 53, "modifiers": []],
        ], startLiveTap: false)
        monitor.handleKeyUp(keyCode: 49, timestampMs: 1_750)
        monitor.handleKeyUp(keyCode: 49, timestampMs: 1_800)
        monitor.handleKeyUp(keyCode: 12, timestampMs: 1_900)

        XCTAssertEqual(collector.events.count, 2)
        XCTAssertEqual(collector.events[0]["phase"] as? String, "press")
        XCTAssertEqual(collector.events[1]["phase"] as? String, "release")
        XCTAssertEqual(collector.events[1]["bindingId"] as? String, "transcribe_audio")
        XCTAssertEqual((collector.events[1]["holdDurationMs"] as? NSNumber)?.int64Value, 750)
    }

    func testHotkeyMonitorDoublePressReleaseSurvivesReconfigureDuringHold() throws {
        final class Collector: @unchecked Sendable {
            private let lock = NSLock()
            var events: [[String: Any]] = []
            func append(_ params: [String: Any]) {
                lock.lock()
                events.append(params)
                lock.unlock()
            }
        }
        let collector = Collector()
        let monitor = MacHotkeyMonitor { method, params in
            if method == "event.hotkeys.triggered" { collector.append(params) }
        }
        let transcribe: [String: Any] = ["id": "transcribe_audio", "doublePressModifier": "command", "thresholdMs": 300]
        monitor.configure(bindings: [transcribe], startLiveTap: false)

        monitor.handleFlagsChanged(currentModifiers: [.command], timestampMs: 1_000)
        monitor.handleFlagsChanged(currentModifiers: [], timestampMs: 1_080)
        monitor.handleFlagsChanged(currentModifiers: [.command], timestampMs: 1_200)
        monitor.configure(bindings: [transcribe, ["id": "cancel_recording", "keyCode": 53, "modifiers": []]], startLiveTap: false)
        monitor.handleFlagsChanged(currentModifiers: [], timestampMs: 2_100)

        XCTAssertEqual(collector.events.count, 2)
        XCTAssertEqual(collector.events[0]["phase"] as? String, "press")
        XCTAssertEqual(collector.events[1]["phase"] as? String, "release")
        XCTAssertEqual(collector.events[1]["bindingId"] as? String, "transcribe_audio")
        XCTAssertEqual((collector.events[1]["holdDurationMs"] as? NSNumber)?.int64Value, 900)
    }

    func testHotkeyBindingParseAcceptsDoublePressWindow() {
        let spec = MacHotkeyBindingSpec.parse(["id": "transcribe_audio", "doublePressModifier": "command", "doublePressWindowMs": 350])
        XCTAssertEqual(spec?.thresholdMs, 350)
    }

    func testAudioStreamUnixSocketBslaDeliveryAndPauseResumeRetention() throws {
        let router = MacHelperRpcRouter(useSystemKeychain: false, enableLiveHardware: false)
        let startRaw = try XCTUnwrap(router.handleLine(#"{"jsonrpc":"2.0","id":20,"method":"audio.startStream","params":{"sampleRateHz":16000,"captureMicrophone":false}}"#))
        let startObj = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(startRaw.utf8)) as? [String: Any])
        let result = try XCTUnwrap(startObj["result"] as? [String: Any])
        let streamId = try XCTUnwrap((result["streamId"] as? NSNumber)?.uint32Value)
        let socketPath = try XCTUnwrap(result["socketPath"] as? String)
        XCTAssertTrue(FileManager.default.fileExists(atPath: socketPath))

        // Connect a real AF_UNIX client to verify live BSLA binary streaming
        let clientFd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        XCTAssertGreaterThanOrEqual(clientFd, 0)
        defer { Darwin.close(clientFd) }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let cPath = socketPath.utf8CString
        withUnsafeMutableBytes(of: &addr.sun_path) { dest in
            cPath.withUnsafeBytes { src in dest.copyMemory(from: src) }
        }
        let connectRes = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.connect(clientFd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        XCTAssertEqual(connectRes, 0)
        // Give the accept DispatchSource a moment to register the connected client
        Thread.sleep(forTimeInterval: 0.05)

        let expectedSamples: [Float] = [0.25, -0.5, 0.75, 0.125]
        XCTAssertTrue(router.audioEngine.writeSamples(streamId: streamId, track: 0, channels: 1, sampleRateHz: 16_000, samples: expectedSamples))

        var buf = [UInt8](repeating: 0, count: BinaryAudioFrame.headerBytes + expectedSamples.count * 4)
        let received = Darwin.recv(clientFd, &buf, buf.count, 0)
        XCTAssertEqual(received, buf.count)
        let decoded = try BinaryAudioFrame.decode(Data(buf))
        XCTAssertEqual(decoded.streamId, streamId)
        XCTAssertEqual(decoded.sampleRateHz, 16_000)
        XCTAssertEqual(decoded.samples, expectedSamples)

        // Pause drops frames without destroying the stream; resume restores delivery
        _ = router.handleLine("{\"jsonrpc\":\"2.0\",\"id\":21,\"method\":\"audio.pauseStream\",\"params\":{\"streamId\":\(streamId)}}")
        XCTAssertEqual(router.audioEngine.streamState(streamId: streamId), .paused)
        XCTAssertFalse(router.audioEngine.writeSamples(streamId: streamId, track: 0, channels: 1, sampleRateHz: 16_000, samples: [0.5]))

        _ = router.handleLine("{\"jsonrpc\":\"2.0\",\"id\":22,\"method\":\"audio.resumeStream\",\"params\":{\"streamId\":\(streamId)}}")
        XCTAssertEqual(router.audioEngine.streamState(streamId: streamId), .running)
        XCTAssertTrue(router.audioEngine.writeSamples(streamId: streamId, track: 0, channels: 1, sampleRateHz: 16_000, samples: [0.5]))

        // Stop cleans up the Unix domain socket file
        _ = router.handleLine("{\"jsonrpc\":\"2.0\",\"id\":23,\"method\":\"audio.stopStream\",\"params\":{\"streamId\":\(streamId)}}")
        XCTAssertFalse(FileManager.default.fileExists(atPath: socketPath))
    }
}
