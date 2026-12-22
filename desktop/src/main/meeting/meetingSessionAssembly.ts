import type { BackendApiClient } from '../backend/backendApiClient';
import { MeetingAnalysisController } from './meetingAnalysis';
import type { MeetingAnalysisResultDto } from './meetingAnalysisResult';
import { MeetingCaptureController } from './meetingCapture';
import { MeetingHistoryController } from './meetingHistory';
import { MeetingLiveLineMerger } from './meetingLiveLines';
import type { HelperAudioStreamDeps } from './meetingMicrophoneEngine';
import { MeetingPostProcessingController } from './meetingPostProcessing';
import { MeetingProposalStore } from './meetingProposals';
import { MeetingPublisher, type MeetingPresentationSink } from './meetingPublisher';
import { MeetingSession } from './meetingSession';
import { MeetingStartupController } from './meetingStartup';
import type { SystemAudioHelperDeps } from './meetingSystemAudioEngine';

type JsonRecord = Record<string, unknown>;

/** The native capabilities a live meeting session records through. */
export interface MeetingNativeDeps {
  microphoneStream: HelperAudioStreamDeps;
  systemAudio: SystemAudioHelperDeps;
  microphoneAccessStatus(): string;
  requestMicrophoneAccess(): Promise<boolean>;
}

export interface MeetingSessionAssemblyDeps {
  api: BackendApiClient;
  native: MeetingNativeDeps;
  sink: MeetingPresentationSink;
  isSidebarCollapsed: boolean;
  getTheme(): unknown;
  getFonts(): unknown;
  getPort(): number;
  getHostToken(): string | null;
  isCompanionWindowOpen(): boolean;
  persistSidebarCollapsed(collapsed: boolean): void;
  showAnalysisLoading(): void;
  showAnalysisResult(result: MeetingAnalysisResultDto): void;
  /** Any published field changed; the coordinator re-derives what depends on the session (detection gate, Board activity, retention). */
  sessionChanged(): void;
  recordingStateChanged(isRecording: boolean): void;
  recordingDidStart(): void;
}

/** Every controller of one live session: the TypeScript shape of one `LiveTranscriptionViewModel` and its `MeetingBridgePublisher`. */
export class MeetingSessionBundle {
  readonly session: MeetingSession;
  readonly publisher: MeetingPublisher;
  readonly history: MeetingHistoryController;
  readonly startup: MeetingStartupController;
  readonly analysis: MeetingAnalysisController;
  readonly liveLines: MeetingLiveLineMerger;
  readonly capture: MeetingCaptureController;
  readonly postProcessing: MeetingPostProcessingController;
  private proposalStore: MeetingProposalStore | null = null;
  private initializationCanceled = false;

  constructor(private readonly deps: MeetingSessionAssemblyDeps) {
    this.session = new MeetingSession(deps.isSidebarCollapsed, {
      changed: () => {
        this.publisher.scheduleReconcile();
        deps.sessionChanged();
      },
      transcriptChanged: () => this.publisher.scheduleTranscriptPatch(),
      meterChanged: () => this.publisher.publishMeter(),
    });
    this.publisher = new MeetingPublisher(this.session, deps.sink, {
      getTheme: () => deps.getTheme(),
      getFonts: () => deps.getFonts(),
      getPort: () => deps.getPort(),
      isCompanionWindowOpen: () => deps.isCompanionWindowOpen(),
      buildProposals: () => this.proposalStore?.buildDtos() ?? [],
    });
    this.history = new MeetingHistoryController(this.session, deps.api, {
      loadAnalysisHistory: (meetingId) => this.analysis.loadAnalysisHistory(meetingId),
      loadLiveTranscriptionDefault: () => this.startup.loadLiveTranscriptionDefault(),
      attemptDeferredTailRetranscription: (meetingId, source, durationSeconds) => {
        void this.postProcessing.attemptDeferredTailRetranscription(meetingId, source, durationSeconds);
      },
      prepareResumeRecordingSession: (options) => this.capture.prepareResumeRecordingSession(options),
      startRecording: () => this.capture.startRecording(),
      resetStreamTiming: () => this.capture.resetStreamTiming(),
      persistSidebarCollapsed: (collapsed) => deps.persistSidebarCollapsed(collapsed),
    });
    this.startup = new MeetingStartupController(this.session, deps.api, {
      sendControlToActiveSockets: (text) => this.capture.sendControlToActiveSockets(text),
      refreshAudioProcesses: () => this.capture.systemAudio.activate(),
    });
    this.liveLines = new MeetingLiveLineMerger(this.session, () => this.history.updateCombinedTranscript());
    this.analysis = new MeetingAnalysisController(this.session, deps.api, this.history, {
      getPort: () => deps.getPort(),
      getHostToken: () => deps.getHostToken(),
      showAnalysisLoading: () => deps.showAnalysisLoading(),
      showAnalysisResult: (result) => deps.showAnalysisResult(result),
    });
    this.capture = new MeetingCaptureController(this.session, deps.api, this.history, this.startup, this.liveLines, {
      getPort: () => deps.getPort(),
      getHostToken: () => deps.getHostToken(),
      microphoneStream: deps.native.microphoneStream,
      systemAudio: deps.native.systemAudio,
      microphoneAccessStatus: () => deps.native.microphoneAccessStatus(),
      requestMicrophoneAccess: () => deps.native.requestMicrophoneAccess(),
      postProcessing: () => this.postProcessing,
      recordingStateChanged: (isRecording) => deps.recordingStateChanged(isRecording),
      recordingDidStart: () => deps.recordingDidStart(),
    });
    this.postProcessing = new MeetingPostProcessingController(this.session, deps.api, this.history, this.analysis, {
      getPort: () => deps.getPort(),
      getHostToken: () => deps.getHostToken(),
      elapsedSeconds: () => this.capture.clock.elapsedSeconds(),
      hasRecordingStarted: () => this.capture.hasRecordingStarted,
    });
  }

  get proposals(): MeetingProposalStore | null {
    return this.proposalStore;
  }

  /** `sessionInitializationTask`: history, the live-transcription preflight, then the transcript and analysis models. A teardown in between stops the chain. */
  async initialize(): Promise<void> {
    await this.history.loadMeetingHistory();
    if (this.initializationCanceled || this.session.isDisposed) return;
    await this.startup.initialize();
    if (this.initializationCanceled || this.session.isDisposed) return;
    await this.startup.loadAvailableModels();
    if (this.initializationCanceled || this.session.isDisposed) return;
    await this.analysis.loadAnalysisModels();
  }

  /** `showAnalysisResult`'s store binding: a new proposal store for the result, published with it, then its linked work refreshed. */
  bindAnalysisResult(result: MeetingAnalysisResultDto): void {
    this.proposalStore?.dispose();
    const store = new MeetingProposalStore(result.suggestedActions ?? [], result.meetingId, result.filename, this.deps.api, () => this.publisher.emitProposalsDelta());
    this.proposalStore = store;
    this.publisher.publishAnalysisResult(result as JsonRecord);
    void store.refreshLinkedWorkStatuses();
  }

  handleBackendEvent(eventType: string, json: JsonRecord): void {
    this.proposalStore?.handleBackendEvent(eventType, json);
  }

  /** `cleanupAllResources`: a live recording stops (a paused one keeps its part unprocessed), then every timer, socket, and engine goes away. */
  dispose(): void {
    this.initializationCanceled = true;
    const vm = this.session.vm;
    if (vm.isRecording) this.capture.stopRecording(!vm.isCapturePaused);
    vm.microphoneAudioLevel = 0;
    vm.systemAudioLevel = 0;
    this.capture.dispose();
    this.postProcessing.dispose();
    this.analysis.dispose();
    this.history.dispose();
    this.liveLines.cancelLineBreakTimer();
    this.proposalStore?.dispose();
    this.proposalStore = null;
    this.session.dispose();
  }
}
