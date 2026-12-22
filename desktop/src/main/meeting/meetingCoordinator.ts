import type { BackendApiClient } from '../backend/backendApiClient';
import type { HostDefaults } from '../hostDefaults';
import type { WindowManager } from '../windows/windowManager';
import type { MeetingAnalysisResultDto } from './meetingAnalysisResult';
import { richClipboardContent } from './meetingClipboard';
import { SIDEBAR_COLLAPSED_DEFAULTS_KEY } from './meetingHistory';
import { handleMeetingIntent, LIVE_ENGINE_CHOICES, type MeetingFocusRequest, type MeetingIntentContext } from './meetingIntents';
import { MEETING_PROTOCOL_VERSION } from './meetingPublisher';
import { MeetingSessionBundle, type MeetingNativeDeps } from './meetingSessionAssembly';
import { MeetingWindowChrome, type MeetingChromeDeps } from './meetingWindowChrome';

type JsonRecord = Record<string, unknown>;

export type BoardMeetingActivity = 'idle' | 'recording' | 'paused' | 'processing';

const NOTETAKER_KIND = 'meetingNotetaker';
const ANALYSIS_KIND = 'meetingAnalysis';
const COMPANION_KIND = 'meetingCompanion';
const MEETING_KINDS = new Set([NOTETAKER_KIND, ANALYSIS_KIND, COMPANION_KIND]);
/** The headless presentation the Board holds while its Notetaker tab is unmounted, as `BoardActivityPublisher.retainedPresentation`. It has no page. */
const BOARD_RETAINED_PRESENTATION = 'board-retained-meeting-session';
/** `LiveTranscriptionViewModel+AutoStart.waitUntil`'s poll for the models to finish loading. */
const AUTO_START_POLL_MS = 100;

/** What a detected or calendar meeting carries into the Notetaker, as `DetectedMeetingInfo`. */
export interface DetectedMeetingInfo {
  bundleId: string;
  pid: number | null;
  calendarTitle: string | null;
  calendarAttendees: string[];
}

export interface MeetingClipboardContent {
  text: string;
  rtf?: string;
}

export interface MeetingCoordinatorDeps {
  api: BackendApiClient;
  windowManager: WindowManager;
  defaults: HostDefaults;
  native: MeetingNativeDeps;
  getTheme(): unknown;
  getFonts(): unknown;
  getPort(): number;
  getHostToken(): string | null;
  writeClipboard(content: MeetingClipboardContent): void;
  openTodo(todoId: string): void;
  openAgentTask(agentTaskId: string): void;
  openSettings(): void;
  openAssistantSession(request: { instruction: string; contextText: string; applicationName: string }): void;
  /** The Board window whose embedded Notetaker is authoritative, or null. */
  embeddedMeetingsHostWindowId(): string | null;
  /** The recording owner, the cancel-recording hotkey, and Voice Mode follow the meeting's `isRecording`. */
  recordingStateChanged(isRecording: boolean): void;
  /** A recording started: the meeting-detected prompt goes away. */
  recordingDidStart(): void;
  /** The Board's meeting activity may have changed. */
  activityChanged(): void;
  /** The native dialogs, links, and openers the windows' chrome intents use. */
  chrome: MeetingChromeDeps;
}

/**
 * Port of `MeetingSessionCoordinator`: owns the single live meeting session and every attached presentation (the standalone or embedded Notetaker, the analysis window, the Companion window). The session is created on the first attach and torn down when the last presentation detaches, so closing one window never interrupts another.
 */
export class MeetingCoordinator {
  private bundle: MeetingSessionBundle | null = null;
  private readonly presentations = new Set<string>();
  private detectedMeetingLaunchPending = false;
  private companionWindowOpen = false;
  private lastActivity: BoardMeetingActivity = 'idle';
  private lastRecording = false;
  private lastSidebarCollapsed: boolean | null = null;
  private readonly chrome: MeetingWindowChrome;

  constructor(private readonly deps: MeetingCoordinatorDeps) {
    this.chrome = new MeetingWindowChrome(deps.windowManager, deps.chrome, {
      isSidebarCollapsed: () => this.bundle?.session.vm.isSidebarCollapsed ?? deps.defaults.getBoolean(SIDEBAR_COLLAPSED_DEFAULTS_KEY, false),
      currentAnalysisResult: () => this.currentAnalysisResult(),
    });
    deps.windowManager.onPresentationClosed((windowId) => this.presentationClosed(windowId));
    deps.windowManager.onWindowsChanged(() => this.releaseRetentionIfStandaloneTookOver());
  }

  // MARK: - Session lifecycle

  private ensureSession(): MeetingSessionBundle {
    if (this.bundle) return this.bundle;
    const { windowManager } = this.deps;
    const bundle = new MeetingSessionBundle({
      api: this.deps.api,
      native: this.deps.native,
      sink: {
        event: (windowId, event) => {
          if (windowId !== BOARD_RETAINED_PRESENTATION) windowManager.callWindowGlobal(windowId, 'window.basilMeetingAssistant.onEvent', [event]);
        },
        meter: (windowId, payload) => {
          if (windowId !== BOARD_RETAINED_PRESENTATION) windowManager.callWindowGlobal(windowId, 'window.basilMeetingAssistant.onMeter', [payload]);
        },
      },
      isSidebarCollapsed: this.deps.defaults.getBoolean(SIDEBAR_COLLAPSED_DEFAULTS_KEY, false),
      getTheme: () => this.deps.getTheme(),
      getFonts: () => this.deps.getFonts(),
      getPort: () => this.deps.getPort(),
      getHostToken: () => this.deps.getHostToken(),
      isCompanionWindowOpen: () => this.companionWindowOpen,
      persistSidebarCollapsed: (collapsed) => this.deps.defaults.set(SIDEBAR_COLLAPSED_DEFAULTS_KEY, collapsed),
      showAnalysisLoading: () => this.showAnalysisLoading(),
      showAnalysisResult: (result) => this.showAnalysisResult(result),
      sessionChanged: () => this.sessionChanged(),
      recordingStateChanged: (isRecording) => this.deps.recordingStateChanged(isRecording),
      recordingDidStart: () => this.deps.recordingDidStart(),
    });
    this.bundle = bundle;
    void bundle.initialize().catch((err: unknown) => {
      console.warn('[BasilDesktop] Meeting session initialization failed:', err instanceof Error ? err.message : String(err));
    });
    this.sessionChanged();
    return bundle;
  }

  /** Re-derives everything that follows the session's state: the detected-meeting gate, the Board's activity, and the Board's retained presentation. */
  private sessionChanged(): void {
    const vm = this.bundle?.session.vm;
    const isRecording = vm?.isRecording === true;
    if (isRecording && !this.lastRecording) this.detectedMeetingLaunchPending = false;
    this.lastRecording = isRecording;
    if (vm && vm.isSidebarCollapsed !== this.lastSidebarCollapsed) {
      this.lastSidebarCollapsed = vm.isSidebarCollapsed;
      this.chrome.applyNotetakerMinimumSize();
    }
    const activity = this.boardActivity();
    if (activity !== this.lastActivity) {
      this.lastActivity = activity;
      this.deps.activityChanged();
    }
    if (this.presentations.has(BOARD_RETAINED_PRESENTATION) && !this.hasWorkWorthKeeping()) {
      setImmediate(() => {
        if (this.presentations.has(BOARD_RETAINED_PRESENTATION) && !this.hasWorkWorthKeeping()) this.detach(BOARD_RETAINED_PRESENTATION);
      });
    }
  }

  private attach(windowId: string): MeetingSessionBundle {
    const bundle = this.ensureSession();
    if (!this.presentations.has(windowId)) {
      this.presentations.add(windowId);
      bundle.publisher.attach(windowId);
    }
    return bundle;
  }

  private detach(windowId: string): void {
    if (!this.presentations.delete(windowId)) return;
    const bundle = this.bundle;
    bundle?.publisher.detach(windowId);
    if (this.presentations.size > 0 || !bundle) return;
    this.bundle = null;
    bundle.dispose();
    this.detectedMeetingLaunchPending = false;
    this.lastRecording = false;
    this.sessionChanged();
  }

  private presentationClosed(windowId: string): void {
    if (windowId === COMPANION_KIND || this.deps.windowManager.getWindowKind(windowId) === COMPANION_KIND) this.companionWindowPresenceDidChange(false);
    if (windowId === 'basilBoard') this.detach(BOARD_RETAINED_PRESENTATION);
    this.detach(windowId);
  }

  /** `webPresentationDidBecomeReady`, behind the incoming bridge's protocol check. A renderer reload reports ready again and gets a fresh snapshot. */
  presentationReady(windowId: string, protocolVersion: unknown): void {
    if (protocolVersion !== MEETING_PROTOCOL_VERSION) {
      console.error(`[BasilDesktop] ${windowId} rejected an unsupported meeting bridge protocol: ${String(protocolVersion)}`);
      return;
    }
    const bundle = this.attach(windowId);
    bundle.publisher.sendSnapshot(windowId);
    const kind = this.deps.windowManager.getWindowKind(windowId);
    if (kind === COMPANION_KIND) this.companionWindowPresenceDidChange(true);
    if (kind === NOTETAKER_KIND && !this.deps.windowManager.isEmbeddedView(windowId)) this.chrome.applyNotetakerMinimumSize();
  }

  get isSessionActive(): boolean {
    return this.bundle !== null;
  }

  /** True while the meeting records, including while its capture is paused. Voice Mode stays suspended for the whole recording. */
  get isRecording(): boolean {
    return this.bundle?.session.vm.isRecording === true;
  }

  // MARK: - Board

  /** `BoardMeetingActivity.current(of:)`. A paused recording still holds the session open, so it counts as recording for retention. */
  boardActivity(): BoardMeetingActivity {
    const vm = this.bundle?.session.vm;
    if (!vm) return 'idle';
    if (vm.isRecording) return vm.isCapturePaused ? 'paused' : 'recording';
    if (vm.connectionState === 'connecting' || vm.transcriptionState === 'loadingModels' || vm.isPostProcessing || vm.isAnalyzing) return 'processing';
    return 'idle';
  }

  /** `BoardMeetingActivity.hasWorkWorthKeeping`. */
  private hasWorkWorthKeeping(): boolean {
    const vm = this.bundle?.session.vm;
    return Boolean(vm && (vm.isRecording || vm.isPostProcessing || vm.isAnalyzing));
  }

  private isStandaloneNotetakerVisible(): boolean {
    const record = this.deps.windowManager.getRecord(NOTETAKER_KIND);
    return Boolean(record && !record.browserWindow.isDestroyed() && record.browserWindow.isVisible());
  }

  /** `retainMeetingSessionIfBusy`: called just before the Board tears down its embedded Notetaker, so a recording carries on while another tab shows. */
  retainForBoardIfBusy(): void {
    if (this.presentations.has(BOARD_RETAINED_PRESENTATION) || this.isStandaloneNotetakerVisible() || !this.hasWorkWorthKeeping()) return;
    this.attach(BOARD_RETAINED_PRESENTATION);
  }

  private releaseRetentionIfStandaloneTookOver(): void {
    if (this.isStandaloneNotetakerVisible()) this.detach(BOARD_RETAINED_PRESENTATION);
  }

  themeChanged(): void {
    this.bundle?.publisher.publishThemeChanged();
  }

  handleBackendEvent(eventType: string, json: JsonRecord): void {
    this.bundle?.handleBackendEvent(eventType, json);
  }

  /** The helper's `audio.systemAudioFailed`: a selected-process tap stopped yielding audio. */
  handleSystemAudioFailed(streamId: number, message: string): void {
    this.bundle?.capture.systemAudio.handleHelperFailure(streamId, message);
  }

  // MARK: - Show

  /** `showWebMeeting`: raise the Board when its embedded Notetaker is authoritative, otherwise the standalone window. */
  showWebMeeting(): void {
    const boardWindowId = this.deps.embeddedMeetingsHostWindowId();
    if (boardWindowId && !this.isStandaloneNotetakerVisible()) {
      this.deps.windowManager.applyVerb(boardWindowId, 'show');
      const embeddedId = this.deps.windowManager.embeddedViewIdFor(boardWindowId, NOTETAKER_KIND);
      if (embeddedId) this.attach(embeddedId);
      return;
    }
    this.showStandaloneWebMeeting();
  }

  /** The window attaches as it opens, as `MeetingAssistantWindowController.show` does, so an entry path that selects or arms right after finds the session. */
  showStandaloneWebMeeting(): void {
    const record = this.deps.windowManager.openOrFocus(NOTETAKER_KIND);
    this.attach(record.windowId);
  }

  showAnalysisResult(result: MeetingAnalysisResultDto): void {
    const bundle = this.ensureSession();
    bundle.bindAnalysisResult(result);
    this.showAnalysisWindow();
  }

  showAnalysisLoading(): void {
    this.ensureSession();
    this.showAnalysisWindow();
  }

  /** The window the analysis and companion open from: the standalone Notetaker when it is up, otherwise the Board that embeds it, so they open on that window's display. */
  private notetakerLauncherWindowId(): string | undefined {
    if (this.isStandaloneNotetakerVisible()) return NOTETAKER_KIND;
    return this.deps.embeddedMeetingsHostWindowId() ?? undefined;
  }

  /** The analysis window attaches as soon as it opens, as the Swift controller attaches on creation, so a Notetaker closing while it loads cannot end the session. */
  private showAnalysisWindow(): void {
    const record = this.deps.windowManager.openOrFocus(ANALYSIS_KIND, undefined, { launcherWindowId: this.notetakerLauncherWindowId() });
    this.attach(record.windowId);
  }

  showCompanionWindow(): void {
    this.ensureSession();
    const record = this.deps.windowManager.openOrFocus(COMPANION_KIND, undefined, { launcherWindowId: this.notetakerLauncherWindowId() });
    this.attach(record.windowId);
  }

  /** The snapshot carries the thermal state, so a change republishes it. */
  thermalStateChanged(): void {
    this.bundle?.publisher.scheduleReconcile();
  }

  private companionWindowPresenceDidChange(open: boolean): void {
    if (this.companionWindowOpen === open) return;
    this.companionWindowOpen = open;
    this.bundle?.publisher.scheduleReconcile();
  }

  /** Raises the window that owns the target, then tells every presentation to scroll to it. */
  deliverFocusRequest(request: MeetingFocusRequest): void {
    if (request.target === 'transcript') this.showWebMeeting();
    else this.showCompanionWindow();
    this.bundle?.publisher.publishFocusRequest(request);
  }

  // MARK: - Intents

  /** Returns true when the intent came from a meeting presentation. */
  handleIntent(windowId: string, body: JsonRecord): boolean {
    const kind = this.deps.windowManager.getWindowKind(windowId) ?? '';
    if (!MEETING_KINDS.has(kind)) return false;
    const type = typeof body.type === 'string' ? body.type : '';
    if (this.chrome.handle(windowId, kind, body)) return true;
    const bundle = this.bundle;
    if (!bundle || !this.presentations.has(windowId)) return true;
    handleMeetingIntent(this.intentContext(bundle, kind), type, body);
    return true;
  }

  /** The current analysis result, which an analysis export without page text falls back to. */
  currentAnalysisResult(): JsonRecord | null {
    return this.bundle?.publisher.currentAnalysisResult ?? null;
  }

  private intentContext(bundle: MeetingSessionBundle, kind: string): MeetingIntentContext {
    const result = () => bundle.publisher.currentAnalysisResult;
    return {
      session: bundle.session,
      publisher: bundle.publisher,
      history: bundle.history,
      analysis: bundle.analysis,
      recording: {
        startRecording: () => bundle.capture.startRecording(),
        stopRecording: () => bundle.capture.stopRecording(),
        pauseCapture: () => bundle.capture.pauseCapture(),
        resumeCapture: () => bundle.capture.resumeCapture(),
        dismissAutoEnd: () => bundle.capture.dismissAutoEnd(),
        cancelActiveRecording: () => bundle.capture.cancelActiveRecording(),
        setSessionLiveTranscriptionEnabled: (enabled) => bundle.startup.setSessionLiveTranscriptionEnabled(enabled),
        setSessionLiveEngineOverride: (engine) => bundle.startup.setSessionLiveEngineOverride(engine, LIVE_ENGINE_CHOICES),
        setSelectedAudioProcess: (process) => bundle.capture.setSelectedAudioProcess(process),
        startPostProcessing: (operation, startedAutomatically) => bundle.postProcessing.startPostProcessing(operation, startedAutomatically),
      },
      proposals: () => bundle.proposals,
      currentAnalysisFilename: () => (typeof result()?.filename === 'string' ? (result()!.filename as string) : null),
      currentAnalysisCustomInstructions: () => (typeof result()?.customInstructions === 'string' ? (result()!.customInstructions as string) : null),
      copyText: (text, rich) => this.deps.writeClipboard(rich ? richClipboardContent(text, kind === ANALYSIS_KIND) : { text }),
      showCompanionWindow: () => this.showCompanionWindow(),
      deliverFocusRequest: (request) => this.deliverFocusRequest(request),
      openCompanionAssistantSession: (instruction, contextText) =>
        this.deps.openAssistantSession({ instruction, contextText, applicationName: 'Notetaker Companion' }),
      openAppSettings: () => this.deps.openSettings(),
      openTodo: (todoId) => this.deps.openTodo(todoId),
      openAgentTask: (agentTaskId) => this.deps.openAgentTask(agentTaskId),
    };
  }

  // MARK: - Meeting detection entry points

  /** `shouldSuppressDetectedMeetingPrompt`: an accepted launch counts as active from the moment it is reserved. */
  get shouldSuppressDetectedMeetingPrompt(): boolean {
    return this.detectedMeetingLaunchPending || this.bundle?.session.vm.isRecording === true;
  }

  /** `reserveDetectedMeetingLaunch`: false when another detected meeting is already starting or recording. */
  reserveDetectedMeetingLaunch(): boolean {
    if (this.shouldSuppressDetectedMeetingPrompt) return false;
    this.detectedMeetingLaunchPending = true;
    return true;
  }

  /** `showAndStart(arming:)` and `armAutoStart`: the detected meeting's details, microphone and global output, then a start once the models are ready. */
  showAndStart(meeting: DetectedMeetingInfo): void {
    this.showWebMeeting();
    const bundle = this.ensureSession();
    const vm = bundle.session.vm;
    if (meeting.calendarTitle) vm.meetingName = meeting.calendarTitle;
    if (meeting.calendarAttendees.length > 0) vm.meetingParticipants = meeting.calendarAttendees.join(', ');
    vm.enableMicrophone = true;
    vm.systemAudioCaptureMode = 'globalOutput';
    vm.autoStartedBundleId = meeting.bundleId === '' ? null : meeting.bundleId;
    vm.statusMessage = 'Preparing to record detected meeting…';
    const startWhenReady = () => {
      if (this.bundle !== bundle || bundle.session.isDisposed || vm.isRecording) return;
      if (vm.transcriptionState === 'loadingModels') {
        setTimeout(startWhenReady, AUTO_START_POLL_MS);
        return;
      }
      bundle.capture.startRecording();
    };
    startWhenReady();
  }

  /** `showWithCalendarContext`: joining a calendar meeting records microphone and system audio now and waits for the call's app to appear so the recording can end with it. */
  showWithCalendarContext(meeting: DetectedMeetingInfo): void {
    this.showWebMeeting();
    const bundle = this.ensureSession();
    const vm = bundle.session.vm;
    if (meeting.calendarTitle) vm.meetingName = meeting.calendarTitle;
    if (meeting.calendarAttendees.length > 0) vm.meetingParticipants = meeting.calendarAttendees.join(', ');
    vm.enableMicrophone = true;
    vm.systemAudioCaptureMode = 'globalOutput';
    vm.statusMessage = 'Recording microphone and system audio. Join the call; remote audio will be captured once it starts playing.';
    bundle.capture.startRecording();
    vm.isAwaitingAutoEndSource = true;
  }

  adoptDetectedMeetingAudioSource(bundleId: string): boolean {
    return this.bundle?.capture.autoEnd.adoptSource(bundleId) ?? false;
  }

  adoptCallAppFromProbe(bundleIds: string[]): boolean {
    return this.bundle?.capture.autoEnd.adoptSourceFromProbe(bundleIds) ?? false;
  }

  async selectMeeting(meetingId: string): Promise<void> {
    this.showWebMeeting();
    await this.bundle?.history.selectMeeting(meetingId);
  }

  finalizeForEndedMeeting(bundleId: string): boolean {
    const bundle = this.bundle;
    if (!bundle || !bundle.capture.autoEnd.shouldFinalize(bundleId)) return false;
    bundle.capture.stopRecording();
    return true;
  }

  beginAutoEndCountdown(bundleId: string, deadlineEpochMs: number, totalSeconds: number): void {
    this.bundle?.capture.autoEnd.beginCountdown(bundleId, deadlineEpochMs, totalSeconds);
  }

  endAutoEndCountdown(bundleId: string): void {
    this.bundle?.capture.autoEnd.endCountdown(bundleId);
  }
}