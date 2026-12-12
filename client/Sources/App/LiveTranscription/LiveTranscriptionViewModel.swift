import Foundation
import AVFoundation
import Combine
import SwiftUI

@MainActor
class LiveTranscriptionViewModel: ObservableObject {
    // MARK: - Published Properties
    @Published var isRecording = false {
        didSet {
            systemAudioSender.updateGate { $0.isRecording = isRecording }
            // `isRecording` is assigned true more than once while a recording starts, so only a real change may reset the retained audio.
            if isRecording != oldValue {
                recordingStateDidChangeForAudioRetention(isRecording: isRecording)
                NotificationCenter.default.post(
                    name: .liveTranscriptionRecordingStateDidChange,
                    object: self,
                    userInfo: ["isRecording": isRecording]
                )
            }
            if !isRecording {
                autoEndCountdown = nil
                isAutoEndDismissed = false
                isAwaitingAutoEndSource = false
                // The binding belongs to the recording that ended, so a later recording is not matched to the same app.
                autoStartedBundleID = nil
            } else if oldValue == false, autoStartedBundleID == nil {
                // A recording that no detection started has no call app yet. It waits for one, so a call you record by hand also gets the end countdown when its call ends.
                isAwaitingAutoEndSource = true
            }
        }
    }
    @Published var statusMessage = "Ready to start transcription"
    /// Why the last Start did not reach recording, shown as a banner until the next Start. Nil when the last Start succeeded or none has been tried.
    @Published var startFailureMessage: String?
    @Published var transcriptionLines: [TranscriptionLine] = []  // Combined view (interleaved by timestamp)
    @Published var microphoneTranscript: [TranscriptionLine] = []  // Microphone-only transcript
    @Published var systemAudioTranscript: [TranscriptionLine] = []  // System audio-only transcript
    @Published var recordingTimeString = "00:00"
    private let microphoneAudioLevelSubject = CurrentValueSubject<Float, Never>(0.0)
    private let systemAudioLevelSubject = CurrentValueSubject<Float, Never>(0.0)
    var microphoneAudioLevel: Float { microphoneAudioLevelSubject.value }
    var systemAudioLevel: Float { systemAudioLevelSubject.value }
    var microphoneAudioLevelPublisher: AnyPublisher<Float, Never> { microphoneAudioLevelSubject.eraseToAnyPublisher() }
    var systemAudioLevelPublisher: AnyPublisher<Float, Never> { systemAudioLevelSubject.eraseToAnyPublisher() }
    @Published var connectionState: ConnectionState = .ready
    @Published var meetingName: String  // Auto-generated timestamp, but editable
    @Published var meetingPurpose = ""
    @Published var meetingParticipants = ""
    @Published var isSystemAudioAvailable: Bool = false
    @Published private(set) var availableAudioProcesses: [AudioProcessGroup] = []
    
    // Audio source toggles
    @Published var enableMicrophone: Bool = true  // Toggle to enable/disable microphone recording
    @Published var systemAudioCaptureMode: SystemAudioCaptureMode = .globalOutput

    // Capture controls for the active recording part (see LiveTranscriptionViewModel+CaptureControl).
    @Published var isCapturePaused = false {
        didSet { systemAudioSender.updateGate { $0.isCapturePaused = isCapturePaused } }
    }
    @Published var sessionLiveTranscriptionEnabled = true
    /// The engine chosen for this one recording ("local", a cloud provider id, or "basil_account"); nil means the saved default applies. Cleared when the recording ends or a fresh meeting starts, so it never carries over.
    @Published var sessionLiveEngineOverride: String?
    var liveTranscriptionSelectionTouched = false
    var liveTranscriptionWasDisabledThisPart = false
    let recordingClock = RecordingClock()
    /// Sends system audio to its WebSocket off the main thread. Its gate mirrors `isRecording`, `isCapturePaused`, `systemAudioWebSocketTask`, `systemAudioReconnectInFlight` and `systemAudioStreamTimingReady` through their `didSet` observers (see LiveTranscriptionViewModel+SystemAudio).
    lazy var systemAudioSender: SystemAudioChunkSender = makeSystemAudioSender()
    
    // Event-driven batched transcription state
    @Published var transcriptionState: TranscriptionState = .loadingModels
    @Published var accumulatedDuration: Double = 0.0
    @Published var lastTriggerReason: String?
    
    // Model selection
    @Published var availableModels: [String] = []
    @Published var transcriptionModelOptions: [TranscriptionModelOption] = []
    @Published var selectedModel: String = ""
    @Published var isLoadingModels: Bool = false
    
    // Meeting management - dual sources
    @Published var microphoneMeetingId: String?
    @Published var systemAudioMeetingId: String?
    // Shared id that links the mic + system-audio recordings of a single meeting
    // so the backend can group them and reopen them as one interleaved transcript.
    var sessionId: String?
    // Bundle ID this recording was auto-started for (meeting detection). Used to
    // match a backend `meeting_ended` event so auto-end only finalizes the
    // recording that the detection actually started.
    var autoStartedBundleID: String?
    /// Set while the backend has announced that this auto-started recording will end soon; drives the countdown in the meeting window.
    @Published var autoEndCountdown: AutoEndCountdown?
    /// True once the user dismissed the countdown, so the automatic stop is ignored until this recording ends.
    var isAutoEndDismissed = false
    /// True for a recording with no meeting app bound, from the moment it starts until the call's own app shows up in the audio probe and `autoStartedBundleID` is bound to it. A recording that detection started already has its app and never waits. A recording of something that is not a call never sees a call app, so it is never ended automatically.
    var isAwaitingAutoEndSource = false
    
    // MARK: - Recording-part / resume context
    // Drives whether the next recording starts a fresh meeting or resumes an
    // existing logical meeting. Managed in LiveTranscriptionViewModel+RecordingSession.
    enum RecordingMode {
        case fresh
        case resume
    }
    var recordingMode: RecordingMode = .fresh
    // Offset (seconds) where a resumed part begins on the logical meeting timeline.
    var resumeTimelineOffsetSeconds: Double = 0.0
    // Stable ordering index of the current recording part among resumed parts.
    var recordingPartIndex: Int = 0
    // The meeting id this recording was resumed from (diagnostics / grouping).
    var resumedFromMeetingId: String?
    @Published var hasRecordedAudio: Bool = false
    @Published var hasTranscription: Bool = false  // True after transcription completes (allows diarization)
    let backgroundWorkCoordinator = MeetingBackgroundWorkCoordinator()
    
    // Backward compatibility: returns mic meeting ID if available, otherwise system audio
    var currentMeetingId: String? {
        return microphoneMeetingId ?? systemAudioMeetingId
    }
    
    // Post-processing state
    @Published var isPostProcessing: Bool = false
    @Published var postProcessingModel: String = ""
    @Published var postProcessingProgress: Double = 0.0
    @Published var postProcessingStage: String = ""
    @Published var postProcessingMessage: String = ""
    @Published var postProcessingCurrentTime: Double = 0.0
    @Published var postProcessingTotalTime: Double = 0.0
    @Published var postProcessingETA: Double = 0.0
    // Which audio source (1-based) of how many total is currently being
    // re-transcribed. Retranscription runs one backend job per source file, but
    // the duration readout is the cross-source aggregate; these let the UI show
    // "source i of n" instead of mixing a per-file count with an aggregate clock.
    @Published var postProcessingSourceIndex: Int = 0
    @Published var postProcessingSourceTotal: Int = 0
    // The meeting whose retranscription is actually in flight. The progress
    // overlay is only shown when this matches the currently-selected meeting so
    // the bar does not appear on unrelated meetings the user opens mid-process.
    @Published var activePostProcessingMeetingId: String? = nil
    // Combined-duration progress across both sequential tracks (mic + system).
    // Distinct from per-track postProcessingProgress so the bar advances
    // monotonically 0->100% across the whole workload rather than resetting
    // between tracks.
    @Published var postProcessingAggregateProgress: Double = 0.0
    @Published var postProcessingStartedAutomatically: Bool = false
    // Per-source start offsets (seconds) onto the shared session origin, used to
    // correct cross-track start skew when post-processed segments are swapped in.
    // Populated from member start times when known; empty (0 offset) otherwise.
    var postProcessingSourceStartOffsets: [AudioSource: Double] = [:]

    // Per-session post-processing automation overrides. Seeded from the global
    // transcription settings when a recording starts; editable in the Transcript
    // Tools card to change a single run without mutating the saved defaults.
    @Published var sessionAutoRetranscribeOnStop: Bool = false
    @Published var sessionAutoAnalyzeOnComplete: Bool = false
    @Published var sessionAutoAnalyzeModes: [String] = []
    @Published var sessionAutoAnalyzeCustomInstructions: String = ""
    @Published var sessionAutoAnalyzeTiming: String = "after"
    // Mid-recording incremental re-transcription (threshold cadence). When
    // enabled, elapsed windows are re-transcribed with the higher-quality
    // post-processing model while recording continues and spliced into the live
    // transcript. The interval is the cadence (seconds) between window upgrades.
    @Published var sessionAutoRetranscribeDuringRecording: Bool = false
    var sessionRetranscribeWindowSeconds: Int = 600
    // Last upgraded checkpoint (absolute meeting seconds) per track meeting id,
    // so each window covers only newly-elapsed audio and the on-stop tail knows
    // where cadence left off.
    var lastRetranscribeCheckpointByMeeting: [String: Double] = [:]
    // Cadence loop + a single-in-flight guard so a slow large-model window never
    // overlaps the next tick (bounds load against the live ASR).
    var retranscribeCadenceTask: Task<Void, Never>?
    var retranscribeWindowInFlight: Bool = false
    @Published var windowRetranscriptionStatus: WindowRetranscriptionStatus?
    @Published var isApplyingWindowedRetranscription: Bool = false
    // True once the session overrides have been seeded from global defaults for
    // the current recording, so re-fetching settings does not clobber edits.
    var sessionAutomationSeeded: Bool = false
    
    // Analysis state
    @Published var isAnalysisSectionExpanded: Bool = false
    @Published var selectedAnalysisModes: Set<AnalysisMode> = []
    @Published var analysisCustomInstructions: String = ""
    @Published var selectedAnalysisModelId: String? = nil
    @Published var localAnalysisModels: [ReasoningModelInfoVM] = []
    @Published var apiAnalysisModels: [ReasoningModelInfoVM] = []
    @Published var useApiModelsForAnalysis: Bool = false
    @Published var isLoadingAnalysisModels: Bool = false
    @Published var isAnalyzing: Bool = false
    @Published var analysisProgress: Double = 0.0
    @Published var analysisMessage: String = ""
    @Published var currentAnalysisMode: String? = nil
    // Set true when an analysis finishes successfully so the UI can show a
    // persistent "Analysis complete" indicator without the user navigating
    // away and back. Cleared when a new analysis starts or the selection changes.
    @Published var analysisJustCompleted: Bool = false
    @Published var analysisStartedAutomatically: Bool = false
    // The meeting whose analysis is actually in flight (or just completed). The
    // progress overlay and completion badge are only shown when this matches the
    // currently-selected meeting, so an analysis started on meeting A does not
    // render its bar/badge on a different meeting B the user opens mid-process
    // (mirrors activePostProcessingMeetingId for retranscription).
    @Published var activeAnalysisMeetingId: String? = nil
    /// Set once by `MeetingSessionCoordinator.ensureSession()` immediately
    /// after constructing this view model. Never constructed by, or nilled
    /// from, this class itself -- `showAnalysisResults` only reads it to
    /// delegate to `MeetingSessionCoordinator.showAnalysisResult(_:)`.
    weak var meetingSessionCoordinator: MeetingSessionCoordinator?
    @Published var analysisHistory: [AnalysisMetadataEntry] = []
    @Published var isLoadingAnalysisHistory: Bool = false
    @Published var isLoadingAnalysisResult: Bool = false
    @Published var analysisResultRequestedFilename: String?
    /// The meeting `analysisResultRequestedFilename` belongs to, kept so a Retry from the analysis window can reopen it even when that meeting is not the selected one.
    var analysisResultRequestedMeetingId: String?
    @Published var analysisResultLoadError: String?
    
    // Meeting history state
    @Published var isSidebarCollapsed: Bool = false
    @Published var meetings: [MeetingListItem] = []
    @Published var selectedMeetingId: String?  // ID of currently viewed past meeting (nil = new/current)
    @Published var isLoadingMeetings: Bool = false
    @Published var isLoadingMoreMeetings: Bool = false
    @Published var hasMoreMeetings: Bool = false
    @Published var meetingHistoryLoadMoreError: String?
    @Published var loadedMeetingTranscript: BackendMeetingTranscript?  // Transcript of loaded past meeting
    @Published var isViewingPastMeeting: Bool = false  // True when viewing a past meeting (read-only mode)
    // Sidebar full-text search over meeting transcripts/metadata. Empty == the
    // normal recent-meetings list; non-empty routes loadMeetingHistory() through
    // the backend /meetings/search endpoint (debounced via meetingSearchTask).
    @Published var meetingSearchText: String = ""
    @Published var meetingSearchFilters = MeetingHistorySearchFilters()
    var meetingSearchTask: Task<Void, Never>?
    var meetingHistoryRequestGeneration = 0
    
    // Sidebar state persistence
    @AppStorage("liveTranscription.sidebarCollapsed") var storedSidebarCollapsed: Bool = false
    
    // MARK: - Internal Properties (accessible to extensions)
    var audioEngine: AVAudioEngine?
    // Measures the true microphone input sample rate from tap callback throughput
    // so resampling to 16kHz uses the real rate, not the (possibly stale/wrong)
    // declared input format - see AudioInputRateEstimator for the AirPods/aggregate
    // -device motivation. Reset once per setupAudioEngine() call (i.e. once per
    // recording part, including resumed parts); only ever touched inside the tap
    // callback, which runs on CoreAudio's serial IO thread.
    let microphoneRateEstimator = AudioInputRateEstimator()
    var microphoneWebSocketTask: URLSessionWebSocketTask?  // Dedicated WebSocket for microphone audio
    var systemAudioWebSocketTask: URLSessionWebSocketTask? {  // Dedicated WebSocket for system audio
        didSet { systemAudioSender.updateGate { $0.transport = systemAudioWebSocketTask } }
    }
    // Per-source reconnect debounce. A dead socket fails ~10 sends/sec; without
    // these flags every failed chunk would spawn its own reconnect (a storm).
    // Set true while a single reconnect for that source is in flight.
    var microphoneReconnectInFlight = false
    var systemAudioReconnectInFlight = false {
        didSet { systemAudioSender.updateGate { $0.isReconnectInFlight = systemAudioReconnectInFlight } }
    }
    // Reset after a successful source connection or when recording stops.
    // Incremented for each retry to apply capped exponential backoff.
    var microphoneReconnectAttempt = 0
    var systemAudioReconnectAttempt = 0
    var microphoneEngineConfigurationObserver: NSObjectProtocol?
    var microphoneInputRecoveryTask: Task<Void, Never>?
    // Detects a microphone engine that runs without delivering buffers (seen after an input-device switch). Armed while an engine exists; the watchdog task lives exactly as long as the engine does.
    let microphoneLivenessTracker = CaptureLivenessTracker()
    var microphoneLivenessWatchdogTask: Task<Void, Never>?
    // Consecutive stall recoveries that produced no audio; reset once buffers flow again.
    var microphoneStallRecoveryCount = 0
    // Detects a microphone that delivers buffers on schedule but filled with exact zeros, which is what macOS gives a recorder while a call app such as WhatsApp holds the input with voice processing. The stall watchdog above cannot see this because buffers keep arriving.
    let microphoneSilenceTracker = SilentInputTracker()
    let microphoneSilencePolicy = SilentInputPolicy()
    // Reclaim attempts since the microphone last delivered signal; reset once real audio flows again.
    var microphoneSilenceReclaimAttempts = 0
    // True while the microphone is still silent after the reclaim attempts, so the meeting window can warn that the input is being withheld.
    @Published var isMicrophoneSilent = false
    var microphoneWebSocketRecoveryTask: Task<Void, Never>?
    var microphoneRecoveryGeneration = 0
    @Published var microphoneInputRecoveryState: MicrophoneInputRecoveryState = .idle
    // Tracks the system-audio socket's initial-readiness wait, mirroring
    // `connectionTask`/`connectionError` above but kept separate: mic and
    // system-audio connections are established concurrently in
    // startRecording(), so they cannot share one pair of tracking properties.
    var systemAudioConnectionTask: Task<Void, Error>?
    var systemAudioConnectionError: Error?
    var analysisWebSocketTask: URLSessionWebSocketTask?  // WebSocket for analysis progress
    var postProcessingWebSocket: URLSessionWebSocketTask?
    var meetingMetadataSaveTask: Task<Void, Never>?
    var recordingStartTime: Date?

    // A newly created source socket must receive its capture-time control
    // message before it can send PCM, including after reconnecting.
    var microphoneStreamTimingReady = false
    // Holds microphone audio the backend has not confirmed, so a replacement socket can replay it. The system-audio equivalent lives in `systemAudioSender`. See LiveTranscriptionViewModel+AudioRetention.
    let microphoneAudioRetention = OutboundAudioRetention()
    // Looks for a socket that is open but whose backend stopped confirming audio; runs only while recording.
    var audioStallWatchdogTask: Task<Void, Never>?
    var systemAudioStreamTimingReady = false {
        didSet { systemAudioSender.updateGate { $0.isStreamTimingReady = systemAudioStreamTimingReady } }
    }
    
    // Backward compatibility: returns mic WebSocket if available, otherwise system audio
    var webSocketTask: URLSessionWebSocketTask? {
        return microphoneWebSocketTask ?? systemAudioWebSocketTask
    }
    var timerCancellable: AnyCancellable?
    var transcriptionSettings: TranscriptionSettings?
    var websocketUrl: String {
        let port = APIClient.shared.currentPort
        return "ws://localhost:\(port)/whisper-live/asr"
    }
    var cancellables = Set<AnyCancellable>()
    var _systemAudioState: Any?
    var processObserver: AnyCancellable?
    var connectionTask: Task<Void, Error>?
    var connectionError: Error?
    var messageLogCounter: Int = 0  // Counter for reducing log noise
    
    // Single global timer for line break detection (3 second silence from ALL sources = new line)
    var globalLineBreakTimer: Task<Void, Never>?
    var lastBufferSendTime: TimeInterval?
    var isCleaningUp: Bool = false  // Prevent timer recreation during cleanup
    
    // MARK: - Public Properties

    func updateMicrophoneAudioLevel(_ level: Float) {
        microphoneAudioLevelSubject.send(max(0, min(level, 1)))
    }

    func updateSystemAudioLevel(_ level: Float) {
        systemAudioLevelSubject.send(max(0, min(level, 1)))
    }
    
    // MARK: - Internal Types (accessible to extensions)
    
    /// Settings for transcription from backend
    struct TranscriptionSettings: Codable {
        let model_unload_delay: Int
        let auto_paste: Bool
        let auto_close_on_paste: Bool
        let language: String
        let selected_model: String
        let widget_size: WidgetSize?
        let widget_position: WidgetPosition?
        // Meeting post-processing automation defaults (see backend
        // TranscriptionSettings). Defaulted + defensively decoded so older
        // payloads decode without error.
        var auto_retranscribe_on_stop: Bool = false
        var auto_retranscribe_during_recording: Bool = false
        var retranscribe_window_seconds: Int = 600
        var auto_analyze_on_complete: Bool = false
        var auto_analyze_modes: [String] = []
        var auto_analyze_custom_instructions: String = ""
        var auto_analyze_timing: String = "after"
        var live_transcription_by_default: Bool = true

        enum CodingKeys: String, CodingKey {
            case model_unload_delay, auto_paste, auto_close_on_paste, language
            case selected_model, widget_size, widget_position
            case auto_retranscribe_on_stop, auto_retranscribe_during_recording, retranscribe_window_seconds
            case auto_analyze_on_complete
            case auto_analyze_modes, auto_analyze_custom_instructions, auto_analyze_timing
            case live_transcription_by_default
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            model_unload_delay = try c.decode(Int.self, forKey: .model_unload_delay)
            auto_paste = try c.decode(Bool.self, forKey: .auto_paste)
            auto_close_on_paste = try c.decode(Bool.self, forKey: .auto_close_on_paste)
            language = try c.decode(String.self, forKey: .language)
            selected_model = try c.decode(String.self, forKey: .selected_model)
            widget_size = try c.decodeIfPresent(WidgetSize.self, forKey: .widget_size)
            widget_position = try c.decodeIfPresent(WidgetPosition.self, forKey: .widget_position)
            auto_retranscribe_on_stop = try c.decodeIfPresent(Bool.self, forKey: .auto_retranscribe_on_stop) ?? false
            auto_retranscribe_during_recording = try c.decodeIfPresent(Bool.self, forKey: .auto_retranscribe_during_recording) ?? false
            retranscribe_window_seconds = try c.decodeIfPresent(Int.self, forKey: .retranscribe_window_seconds) ?? 600
            auto_analyze_on_complete = try c.decodeIfPresent(Bool.self, forKey: .auto_analyze_on_complete) ?? false
            auto_analyze_modes = try c.decodeIfPresent([String].self, forKey: .auto_analyze_modes) ?? []
            auto_analyze_custom_instructions = try c.decodeIfPresent(String.self, forKey: .auto_analyze_custom_instructions) ?? ""
            auto_analyze_timing = try c.decodeIfPresent(String.self, forKey: .auto_analyze_timing) ?? "after"
            live_transcription_by_default = try c.decodeIfPresent(Bool.self, forKey: .live_transcription_by_default) ?? true
        }
    }
    
    /// Response wrapper for transcription settings
    struct TranscriptionSettingsResponse: Codable {
        let status: String
        let settings: TranscriptionSettings
    }
    
    // MARK: - System Audio State (macOS 14.0+)
    @available(macOS 14.0, *)
    var systemAudioState: SystemAudioState? {
        get { _systemAudioState as? SystemAudioState }
        set { 
            _systemAudioState = newValue
            if let state = newValue {
                // Set up observation of availableAudioProcesses
                state.$availableAudioProcesses
                    .sink { [weak self] processes in
                        self?.availableAudioProcesses = processes
                    }
                    .store(in: &cancellables)
                
                // Single observation point for process selection
                state.$selectedAudioProcess
                    .sink { [weak self] process in
                        guard let self = self else { return }
                        if let process = process {
                            #if DEBUG
                            DevLogger.shared.info("Process selection changed to: \(process.name)", context: "LiveTranscriptionViewModel")
                            #endif
                            
                            // Only set up audio tap if we're not recording and there isn't already a tap for this process
                            if !self.isRecording && (self.systemAudioState?.processTap?.process.id != process.id) {
                                self.setupSystemAudioTap(for: process)
                            }
                            
                            // Stop the process group timer when a process is selected
                            // We don't need to keep polling once a selection is made
                            self.processObserver?.cancel()
                            self.processObserver = nil
                            #if DEBUG
                            DevLogger.shared.info("Stopped process group polling timer (process selected)", context: "LiveTranscriptionViewModel")
                            #endif
                        } else {
                            // Restart the process group timer when no process is selected
                            // Only if we're showing the selection UI and NOT cleaning up
                            if self.processObserver == nil && self.isSystemAudioAvailable && !self.isCleaningUp {
                                #if DEBUG
                                DevLogger.shared.info("Restarting process group polling timer (no process selected)", context: "LiveTranscriptionViewModel")
                                #endif
                                self.setupProcessGroupTimer()
                            }
                        }
                    }
                    .store(in: &cancellables)
            }
        }
    }
    
    @available(macOS 14.0, *)
    var selectedAudioProcess: AudioProcess? {
        get { systemAudioState?.selectedAudioProcess }
        set {
            #if DEBUG
            DevLogger.shared.info("ViewModel selectedAudioProcess setter called with: \(newValue?.name ?? "None")", context: "LiveTranscriptionViewModel")
            #endif
            setSelectedAudioProcess(newValue)
        }
    }
    
    var isMicrophoneCaptureActive: Bool {
        isRecording && audioEngine?.isRunning == true
    }

    @available(macOS 14.0, *)
    var isSystemAudioCaptureActive: Bool {
        guard isRecording, let systemAudioState else {
            return false
        }
        return systemAudioState.processTapRecorder?.isRecording == true
            || systemAudioState.globalOutputRecorder?.isRecording == true
    }
    
    // MARK: - Initialization
    init() {
        // Generate default meeting name with timestamp
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        self.meetingName = "Meeting \(formatter.string(from: Date()))"
        
        // Restore sidebar state from storage
        self.isSidebarCollapsed = storedSidebarCollapsed
        
        if #available(macOS 14.0, *) {
            systemAudioState = SystemAudioState()
            systemAudioState?.audioProcessController = AudioProcessController()
            isSystemAudioAvailable = true
        }
    }
    
    // MARK: - Public Interface
    
    /// Toggle recording on/off
    func toggleRecording() {
        if isRecording {
            stopRecording()
        } else {
            startRecording()
        }
    }
    
    /// Pre-initialize the backend models to avoid delay when starting transcription
    func preinitializeBackendModels() async {
        #if DEBUG
        DevLogger.shared.info("Pre-initializing backend models...", context: "LiveTranscriptionViewModel")
        #endif
        
        // The backend does not always listen on 8000; the audio WebSocket already follows the backend's real port, and so must this call. A hardcoded 8000 sent the request to the wrong place, which failed at once and made the bubble look ready.
        guard let url = URL(string: "http://localhost:\(APIClient.shared.currentPort)/whisper-live/initialize") else {
            #if DEBUG
            DevLogger.shared.error("Invalid pre-initialization URL", context: "LiveTranscriptionViewModel")
            #endif
            finishPreinitialize(statusMessage: Self.preinitializeFailureStatusMessage(reason: "The model pre-load address was invalid."))
            return
        }
        
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            
            guard let httpResponse = response as? HTTPURLResponse else {
                #if DEBUG
                DevLogger.shared.error("Invalid HTTP response", context: "LiveTranscriptionViewModel")
                #endif
                finishPreinitialize(statusMessage: Self.preinitializeFailureStatusMessage(reason: "The backend gave an unreadable answer to the model pre-load request."))
                return
            }
            
            #if DEBUG
            if let responseString = String(data: data, encoding: .utf8) {
                DevLogger.shared.info("Backend response (\(httpResponse.statusCode)): \(responseString)", context: "LiveTranscriptionViewModel")
            }
            #endif
            
            if httpResponse.statusCode == 200 {
                // Parse JSON response
                if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let status = json["status"] as? String {
                    #if DEBUG
                    DevLogger.shared.info("Backend models pre-initialized with status: \(status)", context: "LiveTranscriptionViewModel")
                    #endif
                    let failureReason = Self.preinitializeFailureReason(status: status, json: json)
                    if let failureReason {
                        // The backend reports a failed engine load with HTTP 200, so this is the only place the reason is visible before Start.
                        Self.logReleaseDiagnostic("live transcription engine pre-initialization failed. Reason: \(failureReason)")
                    }
                    finishPreinitialize(statusMessage: failureReason.map(Self.preinitializeFailureStatusMessage) ?? "Ready to start transcription")
                } else {
                    #if DEBUG
                    DevLogger.shared.warning("Could not parse backend response, assuming success", context: "LiveTranscriptionViewModel")
                    #endif
                    finishPreinitialize(statusMessage: "Ready to start transcription")
                }
            } else {
                #if DEBUG
                DevLogger.shared.error("Backend returned status \(httpResponse.statusCode)", context: "LiveTranscriptionViewModel")
                #endif
                let reason = "The backend answered the model pre-load request with HTTP \(httpResponse.statusCode)."
                Self.logReleaseDiagnostic("live transcription engine pre-initialization failed. Reason: \(reason)")
                finishPreinitialize(statusMessage: Self.preinitializeFailureStatusMessage(reason: reason))
            }
        } catch {
            #if DEBUG
            DevLogger.shared.error("Failed to pre-initialize backend models: \(error.localizedDescription)", context: "LiveTranscriptionViewModel")
            #endif
            let timedOut = (error as? URLError)?.code == .timedOut
            // A timeout usually means the backend is still downloading or loading the model, which it keeps doing after this request gives up.
            let reason = timedOut
                ? "The live transcription model is still loading, which can take a few minutes the first time because it downloads."
                : "The backend could not be reached to load the live transcription model: \(error.localizedDescription)"
            Self.logReleaseDiagnostic("live transcription engine pre-initialization did not complete (POST \(url.absoluteString)). Reason: \(reason)")
            finishPreinitialize(statusMessage: Self.preinitializeFailureStatusMessage(reason: reason))
        }
    }

    /// Leaves the loading state once the pre-load request has ended, however it ended.
    ///
    /// The request can outlive the moment the user starts recording or switches live transcription off, so it never touches a recording's own state or message, and a meeting that is record-only keeps its own idle message instead of a live-engine one.
    ///
    /// The loading state is the one thing it always clears, even during a recording. A meeting started from a hotkey or a detected call can begin recording before the window's `initialize()` has finished, which sets the loading state after Start. The backend's live frames carry no transcription state to replace it, so if this did not clear it, the Notetaker bubble would show processing purple for the rest of the meeting and after it, with nothing running.
    @MainActor
    func finishPreinitialize(statusMessage message: String) {
        if transcriptionState == .loadingModels || !isRecording {
            transcriptionState = .idle  // Start stays available: recording works without the live engine.
        }
        guard !isRecording else { return }
        statusMessage = sessionLiveTranscriptionEnabled ? message : Self.recordOnlyIdleStatusMessage
    }

    /// The reason a pre-initialize response describes a failed engine load, or nil when the engine loaded.
    nonisolated static func preinitializeFailureReason(status: String, json: [String: Any]) -> String? {
        guard status == "failed" else { return nil }
        let detail = (json["last_initialize_error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return detail.isEmpty ? "The live transcription engine could not be loaded." : detail
    }

    /// Words shown in place of "Ready" when the live engine did not load: names the reason and says recording still works.
    nonisolated static func preinitializeFailureStatusMessage(reason: String) -> String {
        let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let sentence = trimmed.hasSuffix(".") ? trimmed : trimmed + "."
        return "Live transcription is not ready: \(sentence) You can still press Start: Basil records the audio and tries to load the model again."
    }
    
    /// Initialize the ViewModel and set up system audio
    func initialize() async {
        #if DEBUG
        DevLogger.shared.info("Initializing LiveTranscriptionViewModel", context: "LiveTranscriptionViewModel")
        #endif
        
        // Set loading state immediately
        transcriptionState = .loadingModels
        statusMessage = "Loading models..."
        
        #if DEBUG
        DevLogger.shared.info("Set transcription state to loadingModels", context: "LiveTranscriptionViewModel")
        #endif
        
        // Pre-initialize backend models only when this meeting will transcribe live.
        await loadLiveTranscriptionDefault()
        if sessionLiveTranscriptionEnabled {
            await preinitializeBackendModels()
        } else {
            transcriptionState = .idle
            statusMessage = Self.recordOnlyIdleStatusMessage
        }
        
        if #available(macOS 14.0, *) {
            guard let controller = systemAudioState?.audioProcessController else {
                #if DEBUG
                DevLogger.shared.error("No AudioProcessController available", context: "LiveTranscriptionViewModel")
                #endif
                return
            }
            
            #if DEBUG
            DevLogger.shared.info("Activating AudioProcessController", context: "LiveTranscriptionViewModel")
            #endif
            
            controller.activate()
            
            // Fetch process groups immediately
            let groups = controller.processGroups
            #if DEBUG
            DevLogger.shared.info("Found \(groups.count) process groups:", context: "LiveTranscriptionViewModel")
            for group in groups {
                DevLogger.shared.info("  Group '\(group.title)' has \(group.processes.count) processes", context: "LiveTranscriptionViewModel")
            }
            #endif
            
            // Update the available processes
            availableAudioProcesses = groups
            
            // Start the process group timer
            setupProcessGroupTimer()
            
            // Now set up the rest of system audio
            setupSystemAudio()
        }
    }
    
    /// Clean up all resources when the view is being removed
    func cleanupAllResources() {
        #if DEBUG
        DevLogger.shared.info("cleanupAllResources() called - starting aggressive cleanup", context: "LiveTranscriptionViewModel")
        #endif
        
        // Set flag to prevent timer recreation
        isCleaningUp = true
        
        // Stop recording if active
        if isRecording {
            #if DEBUG
            DevLogger.shared.info("Stopping active recording before cleanup", context: "LiveTranscriptionViewModel")
            #endif
            // Closing the window while paused keeps the part but leaves it unprocessed.
            stopRecording(runPostStopActions: !isCapturePaused)
        }
        
        // AGGRESSIVELY cancel the process observer timer
        if let observer = processObserver {
            #if DEBUG
            DevLogger.shared.info("Canceling process observer timer", context: "LiveTranscriptionViewModel")
            #endif
            observer.cancel()
        }
        processObserver = nil
        
        updateMicrophoneAudioLevel(0.0)
        updateSystemAudioLevel(0.0)
        
        // AGGRESSIVELY cancel recording timer
        if let timer = timerCancellable {
            #if DEBUG
            DevLogger.shared.info("Canceling recording timer", context: "LiveTranscriptionViewModel")
            #endif
            timer.cancel()
        }
        timerCancellable = nil
        
        // Clear WebSocket references to avoid orphaned connections
        if let wsTask = microphoneWebSocketTask {
            #if DEBUG
            DevLogger.shared.info("Canceling microphone WebSocket task", context: "LiveTranscriptionViewModel")
            #endif
            wsTask.cancel()
        }
        microphoneWebSocketTask = nil
        
        if let wsTask = systemAudioWebSocketTask {
            #if DEBUG
            DevLogger.shared.info("Canceling system audio WebSocket task", context: "LiveTranscriptionViewModel")
            #endif
            wsTask.cancel()
        }
        systemAudioWebSocketTask = nil
        
        // Cancel any connection tasks
        if let connTask = connectionTask {
            #if DEBUG
            DevLogger.shared.info("Canceling connection task", context: "LiveTranscriptionViewModel")
            #endif
            connTask.cancel()
        }
        connectionTask = nil

        microphoneInputRecoveryTask?.cancel()
        microphoneInputRecoveryTask = nil
        microphoneWebSocketRecoveryTask?.cancel()
        microphoneWebSocketRecoveryTask = nil
        microphoneRecoveryGeneration &+= 1
        microphoneReconnectInFlight = false
        microphoneInputRecoveryState = .idle
        microphoneSilenceTracker.disarm()
        microphoneSilenceReclaimAttempts = 0
        isMicrophoneSilent = false
        
        // Clear cached audio data
        if #available(macOS 14.0, *) {
            #if DEBUG
            DevLogger.shared.info("Cleaning up system audio resources", context: "LiveTranscriptionViewModel")
            #endif
            systemAudioState?.processTap?.invalidate()
            systemAudioState?.processTapRecorder?.stop()
            systemAudioState?.processTapRecorder = nil
            systemAudioState?.audioProcessController = nil
            systemAudioState?.systemAudioLevelObserver?.cancel()
            systemAudioState?.systemAudioLevelObserver = nil
        }
        
        // Reset audio engine and its configuration-change observer.
        stopMicrophoneAudioEngine()
        
        // AGGRESSIVELY clear ALL cancellables
        #if DEBUG
        DevLogger.shared.info("Canceling \(cancellables.count) remaining cancellables", context: "LiveTranscriptionViewModel")
        #endif
        cancellables.forEach { $0.cancel() }
        cancellables.removeAll()
        
        // Reset state flags
        isRecording = false
        connectionState = .ready
        
        #if DEBUG
        DevLogger.shared.info("✅ All resources cleaned up - cleanup complete", context: "LiveTranscriptionViewModel")
        #endif
    }
    
    /// Returns the process observer for cancellation
    func getProcessObserver() -> AnyCancellable? {
        return processObserver
    }
    
    // MARK: - Model Selection
    
    /// Load available transcription models from backend
    func loadAvailableModels() async {
        isLoadingModels = true
        
        let result = await TranscriptionModelOption.loadAll()
        let options = result.allOptions
        let models = options.map(\.displayName)

        await MainActor.run {
            self.availableModels = models
            self.transcriptionModelOptions = options
            self.isLoadingModels = false
            self.selectedModel = result.currentModelId

            if let selectedOption = options.first(where: { $0.id == result.currentModelId || $0.displayName == result.currentModelId }) {
                self.postProcessingModel = selectedOption.displayName
            } else if let firstModel = models.first {
                self.postProcessingModel = firstModel
            }
        }

        #if DEBUG
        DevLogger.shared.info("Loaded \(models.count) available transcription models, current selection: \(result.currentModelId), post-processing default: \(self.postProcessingModel)", context: "LiveTranscriptionViewModel")
        #endif
    }
    
    /// Update selected transcription model
    /// Note: Change takes effect on next recording start, not mid-session
    func updateSelectedModel(_ modelId: String) async {
        guard !isRecording else {
            #if DEBUG
            DevLogger.shared.warning("Cannot change model while recording is active", context: "LiveTranscriptionViewModel")
            #endif
            return
        }
        
        selectedModel = modelId
        
        do {
            try await APIClient.shared.updateSelectedTranscriptionModel(modelId)
            #if DEBUG
            DevLogger.shared.info("Updated transcription model to: \(modelId)", context: "LiveTranscriptionViewModel")
            #endif
        } catch {
            #if DEBUG
            DevLogger.shared.error("Failed to update transcription model: \(error)", context: "LiveTranscriptionViewModel")
            #endif
        }
    }
    
}
