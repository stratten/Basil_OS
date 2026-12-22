import Foundation

public final class MacHelperRpcRouter: @unchecked Sendable {
    public typealias NotificationEmitter = @Sendable (_ jsonLine: String) -> Void

    private let vault: MacKeychainVault
    private let loginKeychain: LoginKeychainItem
    private let system: MacSystemAdapter
    private let audio: MacAudioAdapter
    public let audioEngine: MacAudioCaptureEngine
    public let hotkeyMonitor: MacHotkeyMonitor
    private let text: MacTextSelectionAdapter
    private let pim: MacPimAdapter
    private let captureAdapter = ScreenCaptureAdapter()
    private let selectionDetector = TextSelectionDetector()
    private let assistantOutput = AssistantOutputPasteboard()
    private let audioProcessList = AudioProcessList()
    private let enableLiveHardware: Bool
    private let onNotification: NotificationEmitter?

    public init(
        useSystemKeychain: Bool = false,
        enableLiveHardware: Bool = false,
        onNotification: NotificationEmitter? = nil
    ) {
        self.vault = MacKeychainVault(useSystemKeychain: useSystemKeychain)
        self.loginKeychain = LoginKeychainItem(useSystemKeychain: useSystemKeychain)
        self.system = MacSystemAdapter()
        self.audio = MacAudioAdapter()
        self.audioEngine = MacAudioCaptureEngine()
        self.text = MacTextSelectionAdapter()
        self.pim = MacPimAdapter()
        self.enableLiveHardware = enableLiveHardware
        self.onNotification = onNotification
        self.hotkeyMonitor = MacHotkeyMonitor { method, params in
            guard let onNotification else { return }
            let payload: [String: Any] = [
                "jsonrpc": "2.0",
                "method": method,
                "params": params,
            ]
            if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.withoutEscapingSlashes]),
               let line = String(data: data, encoding: .utf8) {
                onNotification(line)
            }
        }
        self.audioEngine.onSystemAudioFailure = { streamId, message in
            guard let onNotification else { return }
            let payload: [String: Any] = [
                "jsonrpc": "2.0",
                "method": "audio.systemAudioFailed",
                "params": ["streamId": streamId, "message": message],
            ]
            if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.withoutEscapingSlashes]),
               let line = String(data: data, encoding: .utf8) {
                onNotification(line)
            }
        }
    }

    private lazy var sessionStateMonitor = MacSessionStateMonitor { [onNotification] kind in
        guard let onNotification else { return }
        let payload: [String: Any] = [
            "jsonrpc": "2.0",
            "method": "system.sessionEvent",
            "params": ["kind": kind],
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let line = String(data: data, encoding: .utf8) {
            onNotification(line)
        }
    }

    private lazy var filePlayback = FilePlaybackPlayer { [onNotification] method, params in
        guard let onNotification else { return }
        let payload: [String: Any] = ["jsonrpc": "2.0", "method": method, "params": params]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.withoutEscapingSlashes]),
           let line = String(data: data, encoding: .utf8) {
            onNotification(line)
        }
    }

    private let appCatalog = AppCatalog()
    private lazy var voiceModeEngine = VoiceModeAudioEngine { [onNotification] method, params in
        guard let onNotification else { return }
        let payload: [String: Any] = ["jsonrpc": "2.0", "method": method, "params": params]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.withoutEscapingSlashes]),
           let line = String(data: data, encoding: .utf8) {
            onNotification(line)
        }
    }

    deinit {
        hotkeyMonitor.stopTap()
        audioEngine.stopAll()
    }

    public func handleLine(_ rawLine: String) -> String? {
        let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        guard let data = trimmed.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let method = json["method"] as? String else {
            return encodeError(id: nil, code: -32700, message: "Parse error")
        }
        let id = json["id"]
        let params = (json["params"] as? [String: Any]) ?? [:]
        let result = dispatch(method: method, params: params)
        switch result {
        case .success(let payload):
            return encodeResult(id: id, result: payload)
        case .failure(let err):
            return encodeError(id: id, code: err.code, message: err.message)
        }
    }

    private struct RpcError: Error {
        let code: Int
        let message: String
    }

    private func dispatch(method: String, params: [String: Any]) -> Result<[String: Any], RpcError> {
        switch method {
        case "system.hello":
            #if arch(arm64)
            let arch = "arm64"
            #else
            let arch = "x64"
            #endif
            return .success([
                "protocolVersion": "basil-native-helper/v1",
                "platform": "darwin",
                "arch": arch,
                "displayServer": "cocoa",
                "capabilities": [
                    "hotkeys": "supported",
                    "textSelection": "supported",
                    "audioLoopback": "supported",
                    "screenCapture": "supported",
                    "credentialVault": "supported",
                    "calendar": "supported",
                    "contacts": "supported",
                    "sleepInhibition": "supported",
                ],
            ])
        case "system.preventSleep":
            let reason = (params["reason"] as? String) ?? "Basil task"
            return .success(["assertionId": system.preventSleep(reason: reason)])
        case "system.allowSleep":
            if let assertionId = params["assertionId"] as? String {
                system.allowSleep(assertionKey: assertionId)
            }
            return .success(["ok": true])
        case "system.checkPermissions":
            return .success(["permissions": system.checkPermissions()])
        case "system.requestPermission":
            guard let permission = params["permission"] as? String else {
                return .failure(RpcError(code: -32602, message: "Missing permission"))
            }
            let emitter = onNotification
            let accepted = system.requestPermission(permission: permission) {
                let payload: [String: Any] = [
                    "jsonrpc": "2.0",
                    "method": "permissions.changed",
                    "params": ["permission": permission],
                ]
                if let data = try? JSONSerialization.data(withJSONObject: payload),
                   let line = String(data: data, encoding: .utf8) {
                    emitter?(line)
                }
            }
            guard accepted else {
                return .failure(RpcError(code: -32602, message: "Unrecognized permission kind"))
            }
            return .success(["ok": true])
        case "system.openPermissionSettings", "system.openSystemSettings":
            if let perm = (params["permission"] as? String) ?? (params["section"] as? String) {
                system.openPermissionSettings(permission: perm)
            }
            return .success(["ok": true])
        case "system.listInstalledApps":
            return .success(["apps": system.listInstalledApps()])
        case "apps.available":
            return .success(["apps": appCatalog.availableApps()])
        case "apps.search":
            return .success(["apps": appCatalog.searchApps(query: (params["query"] as? String) ?? "")])
        case "apps.resolve":
            let bundleIds = ((params["bundleIds"] as? [Any]) ?? []).compactMap { $0 as? String }
            return .success(["apps": appCatalog.resolveApps(bundleIds: bundleIds)])
        case "system.getFrontmostApp":
            return .success(system.getFrontmostApp())
        case "system.observeSessionState":
            if enableLiveHardware {
                sessionStateMonitor.start()
            }
            return .success(["ok": true])
        case "system.sessionState":
            return .success(MacSessionStateMonitor.currentState())
        case "system.thermalState":
            return .success(["state": MacHelperRpcRouter.thermalStateName(ProcessInfo.processInfo.thermalState)])
        case "system.shortcutPreferences":
            return .success(ShortcutPreferences.currentState())
        case "hotkeys.configure":
            let bindings = (params["bindings"] as? [[String: Any]]) ?? []
            let outcome = hotkeyMonitor.configure(bindings: bindings, startLiveTap: enableLiveHardware)
            return .success([
                "registered": outcome.registered,
                "conflicts": outcome.conflicts,
                "tapActive": outcome.tapActive,
            ])
        case "hotkeys.startCapture":
            let bindingId = (params["bindingId"] as? String) ?? "capture"
            let active = hotkeyMonitor.startCapture(bindingId: bindingId, startLiveTap: enableLiveHardware)
            return .success(["ok": true, "bindingId": bindingId, "tapActive": active])
        case "hotkeys.cancelCapture":
            hotkeyMonitor.cancelCapture()
            return .success(["ok": true])
        case "text.getSelectedText":
            return .success(text.getSelectedText())
        case "text.insertText":
            let content = (params["text"] as? String) ?? ""
            let mode = (params["mode"] as? String) ?? "paste_and_restore_clipboard"
            return .success(text.insertText(text: content, mode: mode))
        case "text.detectSelection":
            return .success(enableLiveHardware ? selectionDetector.detect() : TextSelectionDetector.empty)
        case "text.pasteAssistantOutput":
            guard enableLiveHardware else { return .success(["pasted": false, "reason": "live_hardware_disabled"]) }
            return .success(assistantOutput.paste(text: (params["text"] as? String) ?? ""))
        case "text.copyAssistantOutput":
            guard enableLiveHardware else { return .success(["copied": false, "reason": "live_hardware_disabled"]) }
            return .success(assistantOutput.copy(text: (params["text"] as? String) ?? "", rich: (params["rich"] as? Bool) ?? true))
        case "apps.frontmostProcess":
            let pid = AssistantOutputPasteboard.frontmostProcessIdentifier()
            return .success(["pid": pid.map { Int($0) } ?? NSNull()])
        case "apps.activateAndAwaitFrontmost":
            guard let pid = (params["pid"] as? NSNumber)?.int32Value, pid > 0 else {
                return .failure(RpcError(code: -32602, message: "pid is required"))
            }
            guard enableLiveHardware else { return .success(["activated": false, "reason": "live_hardware_disabled"]) }
            let timeout = (params["timeoutMs"] as? NSNumber).map { $0.doubleValue / 1000 } ?? 1.5
            return .success(assistantOutput.activateAndAwaitFrontmost(processIdentifier: pid, timeout: timeout))
        case "audio.listDevices":
            return .success(audio.listDevices())
        case "audio.startStream":
            let sampleRateHz = (params["sampleRateHz"] as? NSNumber)?.uint32Value ?? 16_000
            let captureMic = (params["captureMicrophone"] as? Bool) ?? enableLiveHardware
            do {
                let started = try audioEngine.startStream(
                    sampleRateHz: sampleRateHz,
                    captureMicrophone: captureMic
                )
                return .success([
                    "streamId": started.streamId,
                    "socketPath": started.socketPath,
                    "microphoneActive": started.microphoneActive,
                ])
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "audio.pauseStream":
            if let sid = params["streamId"] as? NSNumber {
                _ = audioEngine.pauseStream(streamId: sid.uint32Value)
            }
            return .success(["ok": true])
        case "audio.resumeStream":
            if let sid = params["streamId"] as? NSNumber {
                _ = audioEngine.resumeStream(streamId: sid.uint32Value)
            }
            return .success(["ok": true])
        case "audio.stopStream":
            if let sid = params["streamId"] as? NSNumber {
                _ = audioEngine.stopStream(streamId: sid.uint32Value)
            }
            return .success(["ok": true])
        case "audio.listProcesses":
            do {
                return .success(["groups": try audioProcessList.groupsPayload()])
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "audio.startSystemAudio":
            guard let sid = params["streamId"] as? NSNumber,
                  let mode = params["mode"] as? String,
                  mode == "globalOutput" || mode == "selectedProcess",
                  let backupDirectory = params["backupDirectory"] as? String, !backupDirectory.isEmpty else {
                return .failure(RpcError(code: -32602, message: "streamId, mode, and backupDirectory required"))
            }
            do {
                let started = try audioEngine.startSystemAudio(
                    streamId: sid.uint32Value,
                    globalOutput: mode == "globalOutput",
                    pid: (params["pid"] as? NSNumber)?.int32Value,
                    processName: params["processName"] as? String,
                    backupDirectory: backupDirectory
                )
                return .success(["sourceName": started.sourceName, "backupFile": started.backupFile])
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "audio.stopSystemAudio":
            if let sid = params["streamId"] as? NSNumber {
                _ = audioEngine.stopSystemAudio(streamId: sid.uint32Value)
            }
            return .success(["ok": true])
        case "audio.probeActivity":
            return .success(audio.probeActivity())
        case "voice.startEngine":
            guard enableLiveHardware else {
                return .failure(RpcError(code: -32000, message: "Voice Mode audio needs live hardware."))
            }
            do {
                let started = try voiceModeEngine.start()
                var payload: [String: Any] = ["echoCancellation": started.echoCancellation]
                if let warning = started.warning { payload["warning"] = warning }
                return .success(payload)
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "voice.stopEngine":
            return .success(["pendingSpeechIds": voiceModeEngine.stop().map { NSNumber(value: $0) }])
        case "voice.enqueuePlayback":
            guard let speechId = (params["speechId"] as? NSNumber).flatMap({ UInt32(exactly: $0.int64Value) }),
                  let encoded = params["pcm"] as? String, let pcm = Data(base64Encoded: encoded) else {
                return .failure(RpcError(code: -32602, message: "speechId and pcm required"))
            }
            voiceModeEngine.enqueuePlayback(speechID: speechId, pcm: pcm)
            return .success(["ok": true])
        case "voice.speechEnded":
            guard let speechId = (params["speechId"] as? NSNumber).flatMap({ UInt32(exactly: $0.int64Value) }) else {
                return .failure(RpcError(code: -32602, message: "speechId required"))
            }
            voiceModeEngine.speechEnded(speechID: speechId)
            return .success(["ok": true])
        case "voice.stopPlayback":
            voiceModeEngine.stopPlayback()
            return .success(["ok": true])
        case "playback.start":
            guard let playbackId = params["playbackId"] as? String, !playbackId.isEmpty,
                  let path = params["path"] as? String, !path.isEmpty else {
                return .failure(RpcError(code: -32602, message: "playbackId and path required"))
            }
            do {
                return .success(["durationSeconds": try filePlayback.start(playbackId: playbackId, path: path)])
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "playback.stop":
            filePlayback.stop()
            return .success(["ok": true])
        case "playback.seek":
            guard let seconds = (params["seconds"] as? NSNumber)?.doubleValue else {
                return .failure(RpcError(code: -32602, message: "seconds required"))
            }
            filePlayback.seek(toSeconds: seconds)
            return .success(filePlayback.status())
        case "playback.status":
            return .success(filePlayback.status())
        case "voice.outputRoute":
            return .success(["route": VoiceModeAudioEngine.detectedOutputRoute()])
        case "meeting.probeAudioActivity":
            let excluded = (params["excludedBundleIds"] as? [Any])?.compactMap { $0 as? String } ?? []
            return .success(MeetingProbeRpc.audioActivity(
                excludedBundleIDs: excluded,
                ownBundleIdentifier: params["ownBundleIdentifier"] as? String
            ))
        case "meeting.joinableCalendarEvents":
            return .success(MeetingProbeRpc.joinableCalendarEvents(
                windowStart: params["windowStart"] as? String,
                windowEnd: params["windowEnd"] as? String
            ))
        case "vault.getItem":
            guard let ns = params["namespace"] as? String, let key = params["key"] as? String else {
                return .failure(RpcError(code: -32602, message: "namespace and key required"))
            }
            if let val = vault.getItem(namespace: ns, key: key) {
                return .success(["value": val])
            }
            return .success(["value": NSNull()])
        case "vault.setItem":
            guard let ns = params["namespace"] as? String,
                  let key = params["key"] as? String,
                  let val = params["value"] as? String else {
                return .failure(RpcError(code: -32602, message: "namespace, key, and value required"))
            }
            do {
                try vault.setItem(namespace: ns, key: key, value: val)
                return .success(["ok": true])
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "vault.deleteItem":
            guard let ns = params["namespace"] as? String, let key = params["key"] as? String else {
                return .failure(RpcError(code: -32602, message: "namespace and key required"))
            }
            do {
                try vault.deleteItem(namespace: ns, key: key)
                return .success(["ok": true])
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "loginKeychain.read":
            guard let key = params["key"] as? String, !key.isEmpty else {
                return .failure(RpcError(code: -32602, message: "key required"))
            }
            switch loginKeychain.read(key: key) {
            case .found(let value):
                return .success(["status": "found", "value": value])
            case .missing:
                return .success(["status": "missing"])
            case .unreadable:
                return .success(["status": "unreadable"])
            }
        case "loginKeychain.write":
            guard let key = params["key"] as? String, !key.isEmpty, let value = params["value"] as? String else {
                return .failure(RpcError(code: -32602, message: "key and value required"))
            }
            do {
                try loginKeychain.write(key: key, value: value)
                return .success(["ok": true])
            } catch {
                return .failure(RpcError(code: -32000, message: error.localizedDescription))
            }
        case "loginKeychain.delete":
            guard let key = params["key"] as? String, !key.isEmpty else {
                return .failure(RpcError(code: -32602, message: "key required"))
            }
            loginKeychain.delete(key: key)
            return .success(["ok": true])
        case "vault.listKeys":
            guard let ns = params["namespace"] as? String else {
                return .failure(RpcError(code: -32602, message: "namespace required"))
            }
            return .success(["keys": vault.listKeys(namespace: ns)])
        case "capture.captureFrontmostWindow":
            return .success(captureAdapter.captureFrontmostWindow())
        case "capture.listOnScreenWindows":
            return .success(captureAdapter.listOnScreenWindows())
        case "capture.captureDisplay":
            return .success(captureAdapter.captureMainDisplay())
        case "calendar.probeActiveMeetings":
            let before = (params["windowMinutesBefore"] as? Int) ?? 10
            let after = (params["windowMinutesAfter"] as? Int) ?? 10
            return .success(pim.probeActiveMeetings(windowMinutesBefore: before, windowMinutesAfter: after))
        case "contacts.lookupByEmail":
            let emails = (params["emails"] as? [String]) ?? []
            return .success(pim.lookupContacts(emails: emails))
        default:
            return .failure(RpcError(code: -32601, message: "Method not found: \(method)"))
        }
    }

    private func encodeResult(id: Any?, result: [String: Any]) -> String {
        let obj: [String: Any] = ["jsonrpc": "2.0", "id": id ?? NSNull(), "result": result]
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes]),
              let str = String(data: data, encoding: .utf8) else {
            return "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32603,\"message\":\"Serialization failed\"}}"
        }
        return str
    }

    /// `MeetingThermalStateName.name(for:)`: the names the meeting surfaces read.
    public static func thermalStateName(_ state: ProcessInfo.ThermalState) -> String {
        switch state {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "nominal"
        }
    }

    private func encodeError(id: Any?, code: Int, message: String) -> String {
        let obj: [String: Any] = [
            "jsonrpc": "2.0",
            "id": id ?? NSNull(),
            "error": ["code": code, "message": message],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes]),
              let str = String(data: data, encoding: .utf8) else {
            return "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32603,\"message\":\"Serialization failed\"}}"
        }
        return str
    }
}
