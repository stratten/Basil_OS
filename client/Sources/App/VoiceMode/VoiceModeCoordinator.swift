import AppKit
import AVFoundation
import Combine
import Foundation

@MainActor
final class VoiceModeCoordinator: ObservableObject {
    static let shared = VoiceModeCoordinator()

    enum Phase: Equatable {
        case off
        case starting
        case listening
        case suspended(String)
        case reconnecting
        case enrolling
        case failed(String)
    }

    @Published private(set) var phase: Phase = .off
    @Published private(set) var enrollmentProgress: VoiceEnrollmentProgress?
    @Published private(set) var lastEnrollmentResult: String?
    @Published private(set) var outputRoute: VoiceOutputRoute = .unknown
    /// True while the person has muted Voice Mode. A muted session is suspended the same way a meeting suspends it: the microphone is released so dictation and other apps can use it, and the backend session stays open and silent until it is unmuted.
    @Published private(set) var isMuted = false

    private static let maximumReconnectAttempts = 20
    private static let meetingMessage = "A meeting is being recorded, so Voice Mode is paused."
    private static let mutedMessage = "Voice Mode is muted and has released the microphone."

    private let inputLevelSubject = PassthroughSubject<Float, Never>()
    private var engine: VoiceAudioEngine?
    private var session: VoiceModeSession?
    private var activeKind: VoiceModeSession.Kind = .session
    private let routeMonitor = VoiceOutputRouteMonitor()
    private var wantsRunning = false
    private var reconnectAttempt = 0
    private var reconnectTask: Task<Void, Never>?
    private var pendingFailure: String?
    private var endedByVoice = false
    private var enrollmentFinished = false
    private var isRestartingEngine = false
    private let recorders = NSHashTable<LiveTranscriptionViewModel>.weakObjects()
    private var meetingSuspended = false
    private var appliedMeetingSuspended = false
    private var isApplyingMeetingState = false
    private var meetingObserver: NSObjectProtocol?
    private var meetingTimer: Task<Void, Never>?

    private init() {
        meetingObserver = NotificationCenter.default.addObserver(
            forName: .liveTranscriptionRecordingStateDidChange,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            let recorder = notification.object as? LiveTranscriptionViewModel
            Task { @MainActor in
                self?.recorderStateChanged(recorder)
            }
        }
    }

    var isRunning: Bool {
        switch phase {
        case .starting, .listening, .suspended, .reconnecting, .enrolling:
            return true
        case .off, .failed:
            return false
        }
    }

    /// The microphone level, 0 to 1, pushed about 15 times a second while the engine captures and once more as 0 when capture stops. The Voice Mode window forwards it to the page's meter.
    var inputLevelPublisher: AnyPublisher<Float, Never> { inputLevelSubject.eraseToAnyPublisher() }

    /// Re-reads the output route immediately. The window calls this when the user changes the route picker so a running session does not wait for the next two-second poll.
    func refreshOutputRoute() {
        routeMonitor.refresh()
    }

    // MARK: - Start and stop

    func start() async {
        guard !isRunning else { return }
        isMuted = false
        phase = .starting
        pendingFailure = nil
        endedByVoice = false
        wantsRunning = true
        reconnectAttempt = 0
        evaluateMeetingState()
        do {
            let status = try await APIClient.shared.getVoiceModeStatus()
            guard status.pack.isInstalled else {
                fail("Install the Voice Mode download first.")
                return
            }
            guard !status.sessionActive else {
                fail("Another Voice Mode session is already running.")
                return
            }
            guard wantsRunning else { return }
            startMeetingWatch()
            try await openSession(kind: .session)
        } catch {
            teardownTransport()
            fail(Self.failureText(for: error))
        }
    }

    /// The user pressed Stop or the window requested it. Persists `enabled = false` so a relaunch does not resume.
    func stop() async {
        let kind = activeKind
        wantsRunning = false
        isMuted = false
        reconnectTask?.cancel()
        reconnectTask = nil
        if let session {
            await session.finish()
        }
        teardownTransport()
        pendingFailure = nil
        phase = .off
        if kind == .session {
            persistEnabled(false)
        }
    }

    /// Called from `applicationWillTerminate`. Leaves `enabled` untouched so the next launch resumes.
    func stopForTermination() {
        wantsRunning = false
        reconnectTask?.cancel()
        reconnectTask = nil
        teardownTransport()
    }

    /// Called once the backend is available at launch. Resumes only when the user left Voice Mode on and microphone permission was already granted.
    func resumeIfEnabledAtLaunch() async {
        guard !BasilRuntimeProfile.suppressesAmbientBehavior, phase == .off else { return }
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { return }
        guard let status = try? await APIClient.shared.getVoiceModeStatus(),
              status.settings.enabled,
              status.pack.isInstalled,
              !status.sessionActive else {
            return
        }
        await start()
    }

    func startEnrollment() async {
        guard !isRunning else { return }
        evaluateMeetingState()
        if meetingSuspended {
            lastEnrollmentResult = "Stop the meeting recording before setting up your voiceprint."
            return
        }
        enrollmentFinished = false
        enrollmentProgress = nil
        lastEnrollmentResult = nil
        pendingFailure = nil
        wantsRunning = false
        phase = .enrolling
        do {
            let status = try await APIClient.shared.getVoiceModeStatus()
            guard status.pack.isInstalled else {
                fail("Install the Voice Mode download first.")
                return
            }
            guard !status.sessionActive else {
                fail("Another Voice Mode session is already running.")
                return
            }
            try await openSession(kind: .enrollment)
        } catch {
            teardownTransport()
            fail(Self.failureText(for: error))
        }
    }

    // MARK: - Session lifecycle

    private func openSession(kind: VoiceModeSession.Kind) async throws {
        let engine = VoiceAudioEngine()
        let session = VoiceModeSession(kind: kind)
        self.engine = engine
        self.session = session
        activeKind = kind
        appliedMeetingSuspended = kind == .session && shouldBeSuspended
        engine.onPlaybackStarted = { [weak session] identifier in
            session?.send(.playbackStarted(identifier))
        }
        engine.onPlaybackIdle = { [weak session] identifier in
            session?.send(.playbackIdle(identifier))
        }
        engine.onConfigurationChange = { [weak self] in
            Task { @MainActor in
                await self?.restartEngine()
            }
        }
        session.onEvent = { [weak self, weak session] event in
            guard let self, let session, self.session === session else { return }
            self.handle(event)
        }
        session.onAudio = { [weak engine] identifier, pcm in
            engine?.enqueuePlayback(speechID: identifier, pcm: pcm)
        }
        session.onClose = { [weak self, weak session] code, detail in
            guard let self, let session, self.session === session else { return }
            self.handleClose(code: code, detail: detail)
        }
        let box = session.socketBox
        engine.setFrameHandler { frame in
            box.sendAudio(frame)
        }
        engine.levelMeter.setHandler { [weak self] level in
            DispatchQueue.main.async {
                MainActor.assumeIsolated { self?.inputLevelSubject.send(level) }
            }
        }
        if !appliedMeetingSuspended {
            do {
                try await engine.start()
            } catch {
                teardownTransport()
                throw error
            }
        }
        guard self.session === session else {
            engine.stop()
            return
        }
        outputRoute = VoiceOutputRouteMonitor.currentEffectiveRoute()
        routeMonitor.onChange = { [weak self, weak session] route in
            self?.outputRoute = route
            session?.send(.outputRoute(route))
        }
        routeMonitor.start()
        try session.connect(route: outputRoute)
    }

    private func teardownTransport() {
        engine?.setFrameHandler(nil)
        engine?.stop()
        engine = nil
        session?.close()
        session = nil
        routeMonitor.stop()
    }

    private func fail(_ message: String) {
        wantsRunning = false
        isMuted = false
        reconnectTask?.cancel()
        reconnectTask = nil
        phase = .failed(message)
    }

    private static func failureText(for error: Error) -> String {
        if let engineError = error as? VoiceAudioEngine.EngineError {
            return engineError.localizedDescription
        }
        return VoiceModeErrorText.message(for: error)
    }

    private func persistEnabled(_ value: Bool) {
        Task {
            _ = try? await APIClient.shared.updateVoiceModeSettings(VoiceModeSettingsUpdate(enabled: value))
        }
    }

    // MARK: - Server events

    private func handle(_ event: VoiceServerEvent) {
        switch event {
        case .ready:
            reconnectAttempt = 0
            session?.setAudioEnabled(true)
            if activeKind == .enrollment {
                phase = .enrolling
                return
            }
            if appliedMeetingSuspended {
                session?.send(.suspend(reason: suspendReason))
                phase = .suspended(suspendMessage)
            } else {
                phase = .listening
            }
            persistEnabled(true)
            Task { await applyMeetingState() }
        case .state, .heard, .speechStart:
            // The backend publishes what was heard, what is spoken and the session phase on the shared event bus, and the page renders them from there.
            break
        case .speechEnd(let identifier):
            engine?.speechEnded(speechID: identifier)
        case .stopPlayback:
            engine?.stopPlayback()
        case .earcon(let name):
            Self.playEarcon(name)
        case .enrollmentProgress(let progress):
            enrollmentProgress = progress
        case .enrollmentComplete(_, let segments):
            enrollmentFinished = true
            lastEnrollmentResult = "Voiceprint saved from \(segments) phrases."
        case .error(_, let message):
            pendingFailure = message
        case .closed(let reason):
            if reason == "user_request" {
                endedByVoice = true
            }
        }
    }

    private static func playEarcon(_ name: String) {
        let soundName: String
        switch name {
        case "listening": soundName = "Tink"
        case "done": soundName = "Pop"
        default: soundName = "Basso"
        }
        NSSound(named: NSSound.Name(soundName))?.play()
    }

    private func handleClose(code: Int, detail: String) {
        let kind = activeKind
        teardownTransport()
        if kind == .enrollment {
            phase = .off
            if !enrollmentFinished {
                lastEnrollmentResult = pendingFailure ?? "Voiceprint setup ended before it finished."
            }
            pendingFailure = nil
            enrollmentProgress = nil
            return
        }
        if let message = pendingFailure {
            pendingFailure = nil
            persistEnabled(false)
            fail(message)
            return
        }
        if endedByVoice {
            endedByVoice = false
            wantsRunning = false
            persistEnabled(false)
            phase = .off
            return
        }
        if code == 4409 {
            fail("Another Voice Mode session is already running.")
            return
        }
        if code == 4400 {
            fail("Voice Mode rejected the connection.")
            return
        }
        if wantsRunning {
            scheduleReconnect()
        } else {
            phase = .off
        }
    }

    private func scheduleReconnect() {
        reconnectAttempt += 1
        guard reconnectAttempt <= Self.maximumReconnectAttempts else {
            fail("Voice Mode lost its connection to Basil and could not reconnect.")
            return
        }
        phase = .reconnecting
        let delaySeconds = min(30, 1 << min(reconnectAttempt - 1, 5))
        reconnectTask?.cancel()
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delaySeconds) * 1_000_000_000)
            guard !Task.isCancelled, let self, self.wantsRunning else { return }
            guard await APIClient.waitUntilBackendAvailable() else { return }
            guard !Task.isCancelled, self.wantsRunning else { return }
            do {
                self.phase = .starting
                try await self.openSession(kind: .session)
            } catch {
                self.teardownTransport()
                if error is VoiceAudioEngine.EngineError {
                    self.fail(Self.failureText(for: error))
                } else {
                    self.scheduleReconnect()
                }
            }
        }
    }

    // MARK: - Engine configuration changes

    private func restartEngine() async {
        guard let engine, session != nil, engine.isRunning, !isRestartingEngine else { return }
        isRestartingEngine = true
        defer { isRestartingEngine = false }
        let pending = engine.pendingSpeechIDs
        engine.stop()
        do {
            try await engine.start()
        } catch {
            teardownTransport()
            fail(Self.failureText(for: error))
            return
        }
        for identifier in pending {
            session?.send(.playbackIdle(identifier))
        }
    }

    // MARK: - Meeting suspend and mute

    /// Voice Mode is suspended while a meeting is being recorded and while the person has muted it. Both release the microphone the same way, so they share one path.
    private var shouldBeSuspended: Bool { meetingSuspended || isMuted }
    private var suspendReason: String { isMuted ? "muted" : "meeting" }
    private var suspendMessage: String { isMuted ? Self.mutedMessage : Self.meetingMessage }

    /// Mutes or unmutes the running session. Muting releases the microphone without ending the session. Ignored when no ordinary session is running, so a voiceprint setup is never muted.
    func setMuted(_ muted: Bool) {
        guard muted != isMuted, isRunning, activeKind == .session else { return }
        isMuted = muted
        Task { await applyMeetingState() }
    }

    private func recorderStateChanged(_ recorder: LiveTranscriptionViewModel?) {
        if let recorder {
            recorders.add(recorder)
        }
        evaluateMeetingState()
    }

    private func evaluateMeetingState() {
        let active = recorders.allObjects.contains { $0.isRecording }
        guard active != meetingSuspended else { return }
        meetingSuspended = active
        Task { await applyMeetingState() }
    }

    private func startMeetingWatch() {
        meetingTimer?.cancel()
        meetingTimer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                guard let self, self.isRunning else { return }
                self.evaluateMeetingState()
            }
        }
    }

    private func applyMeetingState() async {
        guard !isApplyingMeetingState else { return }
        isApplyingMeetingState = true
        defer { isApplyingMeetingState = false }
        while appliedMeetingSuspended != shouldBeSuspended {
            guard activeKind == .session, let session, let engine else { return }
            switch phase {
            case .listening, .suspended:
                break
            default:
                return
            }
            let target = shouldBeSuspended
            if target {
                session.send(.suspend(reason: suspendReason))
                engine.stop()
                phase = .suspended(suspendMessage)
            } else {
                do {
                    try await engine.start()
                } catch {
                    teardownTransport()
                    fail(Self.failureText(for: error))
                    return
                }
                session.send(.resume)
                phase = .listening
            }
            appliedMeetingSuspended = target
        }
        // Muting during a meeting pause, or the meeting ending while muted, changes why the session is suspended without changing whether it is.
        if appliedMeetingSuspended, case .suspended(let shown) = phase, shown != suspendMessage {
            phase = .suspended(suspendMessage)
        }
    }
}
