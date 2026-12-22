import fs from 'node:fs/promises';
import type { BackendApiClient } from '../backend/backendApiClient';
import { MeetingCaptureSockets, type LiveTranscriptionSettings } from './meetingCaptureSockets';
import type { MeetingHistoryController } from './meetingHistory';
import { decodeLiveTranscriptionResponse, LIVE_TRANSCRIPTION_UNAVAILABLE_STATUS, RECORDING_ONLY_STATUS, type MeetingLiveLineMerger } from './meetingLiveLines';
import { MeetingMicrophoneEngine, MICROPHONE_ACCESS_DENIED_MESSAGE, silentInputPolicy, type HelperAudioStreamDeps } from './meetingMicrophoneEngine';
import { captureStateControlMessage, MeetingRecordingClock } from './meetingRecordingClock';
import { MeetingAutoEnd, prepareFreshRecordingSession, prepareResumeRecordingSession, type ResumeRecordingOptions } from './meetingRecordingSession';
import type { MeetingSession } from './meetingSession';
import type { MeetingStartupController } from './meetingStartup';
import { MeetingSystemAudioEngine, newSystemAudioBackupDirectory, type SystemAudioHelperDeps } from './meetingSystemAudioEngine';
import type { AudioSource } from './meetingTranscript';

type JsonRecord = Record<string, unknown>;

const MICROPHONE_STALL_THRESHOLD_SECONDS = 6;
const MICROPHONE_MAX_STALL_RECOVERIES = 4;
const MICROPHONE_UNAVAILABLE_STATUS = 'Microphone unavailable. Retry microphone to continue capture.';

/** The post-processing half the capture path drives at start and stop. */
export interface CapturePostProcessingHooks {
  preloadRetranscriptionModelIfNeeded(): Promise<void>;
  startRetranscribeCadence(): void;
  stopRetranscribeCadence(): void;
  triggerStopAutomationIfNeeded(forceRetranscribe: boolean): void;
  clearRetranscribeCheckpoints(): void;
}

export interface MeetingCaptureDeps {
  getPort(): number;
  getHostToken(): string | null;
  microphoneStream: HelperAudioStreamDeps;
  systemAudio: SystemAudioHelperDeps;
  microphoneAccessStatus(): string;
  requestMicrophoneAccess(): Promise<boolean>;
  postProcessing(): CapturePostProcessingHooks;
  /** `liveTranscriptionRecordingStateDidChange`. */
  recordingStateChanged(isRecording: boolean): void;
  /** `liveTranscriptionRecordingDidStart`. */
  recordingDidStart(): void;
}

const asRecord = (value: unknown): JsonRecord => (value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {});
const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** `MeetingStartFailureMessage.make`. */
export function startFailureMessage(err: unknown, step: string): string {
  const trimmed = errorMessage(err).trim();
  const reason = trimmed === '' ? 'No further detail was reported.' : trimmed.endsWith('.') ? trimmed : `${trimmed}.`;
  return `Recording could not start while ${step}. ${reason} Nothing was recorded, so you can try Start again.`;
}

/** Port of `+AudioEngine`, `+CaptureControl`, `+MicrophoneSilence`, `+ErrorHandling`, `+StartFailure`, `+Timers`, and `+AutoEnd`. */
export class MeetingCaptureController {
  readonly clock = new MeetingRecordingClock();
  readonly sockets: MeetingCaptureSockets;
  readonly microphone: MeetingMicrophoneEngine;
  readonly systemAudio: MeetingSystemAudioEngine;
  readonly autoEnd: MeetingAutoEnd;
  private settings: LiveTranscriptionSettings | null = null;
  private recordingStarted = false;
  private starting = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private livenessWatchdog: ReturnType<typeof setInterval> | null = null;
  private stallRecoveryCount = 0;
  private silenceReclaimAttempts = 0;
  private inputRecovery: Promise<void> | null = null;

  constructor(
    private readonly session: MeetingSession,
    private readonly api: BackendApiClient,
    private readonly history: MeetingHistoryController,
    private readonly startup: MeetingStartupController,
    private readonly liveLines: MeetingLiveLineMerger,
    private readonly deps: MeetingCaptureDeps,
  ) {
    this.autoEnd = new MeetingAutoEnd(session);
    this.sockets = new MeetingCaptureSockets(session, this.clock, {
      getPort: () => deps.getPort(),
      getHostToken: () => deps.getHostToken(),
      settings: () => this.settings,
      recordingStatusMessage: () => this.startup.recordingStatusMessage(),
      message: (source, text) => this.handleMessage(source, text),
      socketFailed: (source, message) => this.handleError(message, source),
      stopRecording: () => this.stopRecording(),
      isMicrophoneInputRecoveryRunning: () => this.inputRecovery !== null,
      systemAudioSourceName: () => this.systemAudio.tappedProcessName,
    });
    this.microphone = new MeetingMicrophoneEngine(deps.microphoneStream, {
      chunk: (data, frameCount) => {
        const startElapsed = Math.max(0, this.clock.elapsedSeconds() - frameCount / 16_000);
        this.sockets.submit('Microphone', data, startElapsed);
      },
      level: (level) => {
        this.session.vm.microphoneAudioLevel = Math.max(0, Math.min(1, level));
      },
    });
    this.systemAudio = new MeetingSystemAudioEngine(session, deps.systemAudio, {
      chunk: (data, startElapsed) => this.sockets.submit('SystemAudio', data, startElapsed),
      recorderFailed: (message) => this.handleSelectedProcessRecorderFailure(message),
      elapsedSeconds: () => this.clock.elapsedSeconds(),
    });
  }

  dispose(): void {
    if (this.session.vm.isRecording) this.stopRecording(false);
    this.systemAudio.dispose();
    this.microphone.stop();
    this.sockets.dispose();
    this.stopTimers();
  }

  /** The `isRecording` observer: retention and the auto-end binding follow real changes only. */
  private setRecording(value: boolean): void {
    const vm = this.session.vm;
    const oldValue = vm.isRecording;
    vm.isRecording = value;
    if (value !== oldValue) {
      this.sockets.recordingStateChanged(value);
      this.deps.recordingStateChanged(value);
    }
    if (!value) {
      vm.autoEndCountdown = null;
      vm.isAutoEndDismissed = false;
      vm.isAwaitingAutoEndSource = false;
      vm.autoStartedBundleId = null;
    } else if (!oldValue && vm.autoStartedBundleId === null) {
      vm.isAwaitingAutoEndSource = true;
    }
  }

  /** `recordingStartTime != nil`: set by the first Start and never cleared. */
  get hasRecordingStarted(): boolean {
    return this.recordingStarted;
  }

  get isSystemAudioCaptureActive(): boolean {
    return this.session.vm.isRecording && this.systemAudio.isCapturing;
  }

  prepareResumeRecordingSession(options: ResumeRecordingOptions): void {
    prepareResumeRecordingSession(this.session, options);
    this.sockets.resetStreamTiming();
  }

  resetStreamTiming(): void {
    this.sockets.resetStreamTiming();
  }

  sendControlToActiveSockets(text: string): void {
    this.sockets.sendControlToActiveSockets(text);
  }

  /** `fetchTranscriptionSettings`: the live socket's model and language, the execution model, and the session automation seeded once. */
  private async fetchTranscriptionSettings(): Promise<void> {
    const response = await this.api.requestRaw('GET', '/settings/transcription', undefined, {}, 30_000);
    if (response.status !== 200) throw new Error('Invalid response from server');
    const settings = asRecord(asRecord(response.data).settings);
    for (const key of ['model_unload_delay', 'auto_paste', 'auto_close_on_paste', 'language', 'selected_model']) {
      if (!(key in settings)) throw new Error(`The data couldn’t be read because it is missing. (${key})`);
    }
    if (typeof settings.language !== 'string' || typeof settings.selected_model !== 'string') throw new Error('The data couldn’t be read because it isn’t in the correct format.');
    this.settings = { language: settings.language, selectedModel: settings.selected_model };
    const vm = this.session.vm;
    const existing = vm.postProcessingModel.trim();
    vm.postProcessingModel = existing !== '' ? existing : settings.selected_model.trim();
    if (!vm.sessionAutomationSeeded) {
      vm.sessionAutoRetranscribeOnStop = settings.auto_retranscribe_on_stop === true;
      vm.sessionAutoRetranscribeDuringRecording = settings.auto_retranscribe_during_recording === true;
      vm.sessionRetranscribeWindowSeconds = typeof settings.retranscribe_window_seconds === 'number' ? settings.retranscribe_window_seconds : 600;
      vm.sessionAutoAnalyzeOnComplete = settings.auto_analyze_on_complete === true;
      vm.sessionAutoAnalyzeModes = Array.isArray(settings.auto_analyze_modes) ? settings.auto_analyze_modes.filter((m): m is string => typeof m === 'string') : [];
      vm.sessionAutoAnalyzeCustomInstructions = typeof settings.auto_analyze_custom_instructions === 'string' ? settings.auto_analyze_custom_instructions : '';
      vm.sessionAutoAnalyzeTiming = typeof settings.auto_analyze_timing === 'string' ? settings.auto_analyze_timing : 'after';
      vm.sessionAutomationSeeded = true;
    }
  }

  private async ensureMicrophoneAccess(): Promise<void> {
    const status = this.deps.microphoneAccessStatus();
    if (status === 'granted') return;
    if (status === 'not-determined') {
      if (!(await this.deps.requestMicrophoneAccess())) throw new Error(MICROPHONE_ACCESS_DENIED_MESSAGE);
      return;
    }
    throw new Error(MICROPHONE_ACCESS_DENIED_MESSAGE);
  }

  startRecording(): void {
    const vm = this.session.vm;
    if (vm.isRecording || this.starting) return;
    if (vm.recordingMode !== 'resume') {
      prepareFreshRecordingSession(this.session);
      this.sockets.resetStreamTiming();
    }
    const hasSystemAudioSelected = vm.isSystemAudioAvailable && (this.systemAudio.selectedProcess() !== null || vm.systemAudioCaptureMode === 'globalOutput');
    if (!vm.enableMicrophone && !hasSystemAudioSelected) {
      vm.statusMessage = 'Please enable at least one audio source';
      vm.startFailureMessage = 'Recording could not start because no audio source is on. Turn on the microphone or choose a system audio source, then press Start.';
      return;
    }
    this.starting = true;
    void this.runStart().finally(() => {
      this.starting = false;
    });
  }

  private async runStart(): Promise<void> {
    const vm = this.session.vm;
    let step = 'connecting to the Basil backend';
    try {
      vm.startFailureMessage = null;
      vm.connectionState = 'connecting';
      vm.statusMessage = 'Connecting to server...';
      if (vm.enableMicrophone) {
        step = 'checking microphone access';
        await this.ensureMicrophoneAccess();
      }
      step = 'reading the transcription settings';
      await this.fetchTranscriptionSettings();
      step = 'loading the transcription model';
      await this.deps.postProcessing().preloadRetranscriptionModelIfNeeded();

      this.setRecording(true);
      this.recordingStarted = true;
      this.clock.start();
      vm.isCapturePaused = false;
      vm.liveTranscriptionWasDisabledThisPart = !vm.sessionLiveTranscriptionEnabled;
      this.startTimer();

      step = 'connecting the audio sources';
      const microphoneConnect = vm.enableMicrophone ? this.sockets.connectMicrophone() : Promise.resolve();
      const systemConnect = this.connectSystemAudioForRecording();
      const [microphoneResult, systemResult] = await Promise.allSettled([microphoneConnect, systemConnect]);
      if (microphoneResult.status === 'rejected') throw microphoneResult.reason;
      if (systemResult.status === 'rejected') throw systemResult.reason;
      if (systemResult.value !== null) vm.statusMessage = systemResult.value;

      if (vm.enableMicrophone) {
        step = 'starting the microphone';
        await this.setupMicrophoneEngine();
      }
      this.setRecording(true);
      vm.connectionState = 'recording';
      vm.statusMessage = this.startup.recordingStatusMessage();
      this.deps.postProcessing().startRetranscribeCadence();
      this.deps.recordingDidStart();
      await this.history.loadMeetingHistory();
    } catch (err) {
      this.rollBackFailedStart(err, step);
    }
  }

  /** `connectSystemAudioForRecording`: a soft-failure message when the microphone can carry on alone. */
  private async connectSystemAudioForRecording(): Promise<string | null> {
    const vm = this.session.vm;
    if (!vm.isSystemAudioAvailable) return null;
    if (vm.systemAudioCaptureMode === 'globalOutput') {
      try {
        await this.sockets.connectSystemAudio('System Audio');
        await this.systemAudio.start({ mode: 'globalOutput' }, newSystemAudioBackupDirectory());
        return null;
      } catch (err) {
        if (vm.enableMicrophone) return `Recording microphone only. System audio could not start: ${errorMessage(err)}`;
        throw err;
      }
    }
    const process = this.systemAudio.selectedProcess();
    if (!process) return null;
    const name = typeof process.name === 'string' ? process.name : 'Unknown';
    try {
      await this.sockets.connectSystemAudio(name);
      await this.systemAudio.start({ mode: 'selectedProcess', process }, newSystemAudioBackupDirectory());
      return null;
    } catch (err) {
      console.warn(`[BasilDesktop] system audio tap for ${name} failed to start: ${errorMessage(err)}`);
      if (!vm.enableMicrophone) throw err;
      this.systemAudio.stop();
      return `Recording microphone only. System audio from ${name} could not start: ${errorMessage(err)}`;
    }
  }

  /** `rollBackFailedStart`: undoes a Start that never reached recording, without post-stop automation. */
  private rollBackFailedStart(err: unknown, step: string): void {
    const vm = this.session.vm;
    const message = startFailureMessage(err, step);
    console.error(`[BasilDesktop] recording start failed while ${step}: ${errorMessage(err)}`);
    const resumedFrom = vm.recordingMode === 'resume' ? vm.resumedFromMeetingId : null;
    const abandoned = resumedFrom === null ? [vm.microphoneMeetingId, vm.systemAudioMeetingId].filter((id): id is string => id !== null) : [];
    this.stopRecording(false);
    vm.hasRecordedAudio = false;
    vm.hasTranscription = false;
    vm.isAwaitingAutoEndSource = false;
    vm.autoStartedBundleId = null;
    vm.microphoneAudioLevel = 0;
    vm.connectionState = 'error';
    vm.statusMessage = message;
    vm.startFailureMessage = message;
    if (resumedFrom !== null) void this.history.selectMeeting(resumedFrom);
    if (abandoned.length === 0) return;
    void (async () => {
      for (const meetingId of abandoned) {
        try {
          await this.api.postJson(`/meetings/${encodeURIComponent(meetingId)}/discard-recording`, {}, 180_000);
        } catch (discardError) {
          console.error(`[BasilDesktop] Failed to discard the empty recording ${meetingId} after a failed start: ${errorMessage(discardError)}`);
        }
      }
      await this.history.loadMeetingHistory();
    })();
  }

  stopRecording(runPostStopActions = true): void {
    const vm = this.session.vm;
    console.info(`[BasilDesktop] stopRecording runPostStopActions=${runPostStopActions} isRecording=${vm.isRecording} connectionState=${vm.connectionState} status=${vm.statusMessage}`);
    this.systemAudio.stop();
    this.sockets.terminateAll();
    this.inputRecovery = null;
    vm.microphoneInputRecoveryState = { kind: 'idle' };
    this.stopMicrophoneEngine();
    this.clock.stop();
    vm.isCapturePaused = false;
    this.setRecording(false);
    vm.connectionState = 'ready';
    vm.sessionLiveEngineOverride = null;
    vm.recordingMode = 'fresh';
    vm.resumeTimelineOffsetSeconds = 0;
    vm.recordingPartIndex = 0;
    vm.resumedFromMeetingId = null;
    vm.hasRecordedAudio = true;
    if (vm.transcriptionLines.length > 0) vm.hasTranscription = true;
    this.stopTimers();
    this.liveLines.cancelLineBreakTimer();
    this.deps.postProcessing().stopRetranscribeCadence();
    vm.microphoneAudioLevel = 0;
    if (!vm.isSystemAudioAvailable || this.systemAudio.selectedProcess() === null) this.systemAudio.stopPolling();
    vm.statusMessage = 'Ready to start transcription';
    const liveWasDisabled = vm.liveTranscriptionWasDisabledThisPart;
    vm.liveTranscriptionWasDisabledThisPart = false;
    if (!runPostStopActions) return;
    this.deps.postProcessing().triggerStopAutomationIfNeeded(liveWasDisabled);
    this.history.autoViewJustFinishedSession();
  }

  private startTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.recordingStarted) return;
      const elapsed = Math.floor(this.clock.elapsedSeconds());
      this.session.vm.recordingTimeString = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
    }, 1000);
  }

  private stopTimers(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  pauseCapture(): void {
    const vm = this.session.vm;
    if (!vm.isRecording || vm.isCapturePaused || vm.connectionState !== 'recording') return;
    this.clock.pause();
    vm.isCapturePaused = true;
    this.stopMicrophoneEngine();
    vm.microphoneAudioLevel = 0;
    this.systemAudio.suspend();
    this.sockets.sendControlToActiveSockets(captureStateControlMessage(true));
    vm.statusMessage = this.startup.recordingStatusMessage();
  }

  async resumeCapture(): Promise<void> {
    const vm = this.session.vm;
    if (!vm.isRecording || !vm.isCapturePaused) return;
    this.clock.resume();
    vm.isCapturePaused = false;
    this.sockets.restartStallClocks();
    if (this.sockets.socket('Microphone')) {
      try {
        this.sockets.sendTiming('Microphone', false);
      } catch (err) {
        this.sockets.recoverMicrophone(`resume timing failed: ${errorMessage(err)}`);
      }
    }
    if (this.sockets.socket('SystemAudio')) {
      try {
        this.sockets.sendTiming('SystemAudio', false);
      } catch (err) {
        this.sockets.recoverSystemAudio(`resume timing failed: ${errorMessage(err)}`);
      }
    }
    if (!vm.isRecording || vm.isCapturePaused) return;
    this.sockets.sendControlToActiveSockets(captureStateControlMessage(false));
    let systemAudioResumeFailed = false;
    try {
      await this.systemAudio.resume();
    } catch (err) {
      systemAudioResumeFailed = true;
      console.error(`[BasilDesktop] Failed to resume system audio capture: ${errorMessage(err)}`);
    }
    if (vm.enableMicrophone && !this.microphone.isRunning && this.sockets.socket('Microphone') && this.inputRecovery === null) {
      try {
        await this.setupMicrophoneEngine();
      } catch (err) {
        vm.microphoneInputRecoveryState = { kind: 'failed', message: errorMessage(err) };
        vm.statusMessage = MICROPHONE_UNAVAILABLE_STATUS;
        return;
      }
    }
    vm.statusMessage = systemAudioResumeFailed ? 'System audio could not resume. Recording microphone only.' : this.startup.recordingStatusMessage();
  }

  /** `cancelActiveRecording`: discards the part's audio and transcript on the backend and its system-audio backups. */
  async cancelActiveRecording(): Promise<void> {
    const vm = this.session.vm;
    if (!vm.isRecording) return;
    const meetingIds = [vm.microphoneMeetingId, vm.systemAudioMeetingId].filter((id): id is string => id !== null);
    const resumedFrom = vm.recordingMode === 'resume' ? vm.resumedFromMeetingId : null;
    const backupDirectories = this.systemAudio.backupDirectoriesForCancel();
    this.history.cancelScheduledMetadataSave();
    this.stopRecording(false);
    vm.hasRecordedAudio = false;
    vm.hasTranscription = false;
    this.deps.postProcessing().clearRetranscribeCheckpoints();
    for (const directory of backupDirectories) {
      try {
        await fs.rm(directory, { recursive: true, force: true });
      } catch (err) {
        console.error(`[BasilDesktop] Failed to delete canceled system-audio backup ${directory}: ${errorMessage(err)}`);
      }
    }
    let failedDiscards = 0;
    for (const meetingId of meetingIds) {
      try {
        await this.api.postJson(`/meetings/${encodeURIComponent(meetingId)}/discard-recording`, {}, 180_000);
      } catch (err) {
        failedDiscards += 1;
        console.error(`[BasilDesktop] Failed to discard canceled recording ${meetingId}: ${errorMessage(err)}`);
      }
    }
    if (resumedFrom !== null) {
      await this.history.loadMeetingHistory();
      await this.history.selectMeeting(resumedFrom);
    } else {
      await this.history.startNewMeeting();
    }
    vm.statusMessage = failedDiscards === 0 ? 'Recording canceled' : 'Recording canceled, but some audio could not be deleted';
  }

  setSelectedAudioProcess(process: JsonRecord): void {
    this.systemAudio.setSelectedProcess(process);
  }

  /** `handleSelectedProcessRecorderFailure`: the selected app's tap stopped, so the recording continues on the microphone alone. */
  private handleSelectedProcessRecorderFailure(message: string): void {
    this.systemAudio.stopAfterRecorderFailure();
    this.sockets.cancelSocket('SystemAudio');
    this.session.vm.statusMessage = `Recording microphone only. ${message}`;
  }

  /** Routes a live frame from either source into the transcript. */
  private handleMessage(source: AudioSource, text: string): void {
    const response = decodeLiveTranscriptionResponse(text);
    if (!response) return;
    if (response.status === LIVE_TRANSCRIPTION_UNAVAILABLE_STATUS) {
      this.startup.handleLiveTranscriptionUnavailable(response.detail);
      return;
    }
    if (response.status === RECORDING_ONLY_STATUS) return;
    this.liveLines.applyResponseState(response);
    this.liveLines.appendLiveLines(response.lines, source);
  }

  /** `handleError(_:source:)` for a socket that failed while connected: an active recording reconnects only that source. */
  private handleError(message: string, source: AudioSource): void {
    const vm = this.session.vm;
    console.warn(`[BasilDesktop] live transcription error source=${source} isRecording=${vm.isRecording} error=${message}`);
    if (!vm.isRecording || vm.connectionState === 'ready') return;
    if (source === 'Microphone') this.sockets.recoverMicrophone(message);
    else this.sockets.recoverSystemAudio(message);
  }

  // MARK: Microphone engine, liveness, and silence

  /** `setupAudioEngine`. */
  private async setupMicrophoneEngine(): Promise<void> {
    await this.microphone.start();
    this.startLivenessWatchdog();
  }

  /** `stopMicrophoneAudioEngine`. */
  private stopMicrophoneEngine(): void {
    this.silenceReclaimAttempts = 0;
    this.session.vm.isMicrophoneSilent = false;
    if (this.livenessWatchdog) clearInterval(this.livenessWatchdog);
    this.livenessWatchdog = null;
    this.microphone.stop();
  }

  private startLivenessWatchdog(): void {
    if (this.livenessWatchdog) clearInterval(this.livenessWatchdog);
    this.livenessWatchdog = setInterval(() => this.evaluateMicrophoneLiveness(), 1000);
  }

  private evaluateMicrophoneLiveness(): void {
    const vm = this.session.vm;
    if (!vm.isRecording || !vm.enableMicrophone || vm.isCapturePaused || !this.microphone.isRunning || this.inputRecovery !== null || this.sockets.microphoneReconnectInFlight) return;
    if (this.evaluateMicrophoneSilence()) return;
    if (this.microphone.liveness.hasReceivedActivitySinceArming) this.stallRecoveryCount = 0;
    const stall = this.microphone.liveness.stallDuration();
    if (stall === null || stall < MICROPHONE_STALL_THRESHOLD_SECONDS) return;
    this.stallRecoveryCount += 1;
    if (this.stallRecoveryCount > MICROPHONE_MAX_STALL_RECOVERIES) {
      console.error(`[BasilDesktop] Microphone delivered no audio after ${MICROPHONE_MAX_STALL_RECOVERIES} recoveries; giving up`);
      this.stopMicrophoneEngine();
      this.stallRecoveryCount = 0;
      vm.microphoneInputRecoveryState = { kind: 'failed', message: 'The microphone stopped delivering audio.' };
      vm.connectionState = this.isSystemAudioCaptureActive ? 'recording' : 'error';
      vm.statusMessage = MICROPHONE_UNAVAILABLE_STATUS;
      return;
    }
    console.warn(`[BasilDesktop] Microphone delivered no audio for ${stall.toFixed(1)}s; recovering (attempt ${this.stallRecoveryCount})`);
    this.recoverMicrophoneCapture();
  }

  /** `evaluateMicrophoneSilence`: true when it started a reclaim, so the stall check skips this tick. */
  private evaluateMicrophoneSilence(): boolean {
    const vm = this.session.vm;
    const tracker = this.microphone.silence;
    const silentFor = tracker.silenceDuration();
    if (silentFor === null) {
      if (tracker.hasHeardSignalSinceArming) {
        this.silenceReclaimAttempts = 0;
        if (vm.isMicrophoneSilent) vm.isMicrophoneSilent = false;
      }
      return false;
    }
    if (silentInputPolicy.shouldWarn(silentFor, this.silenceReclaimAttempts) && !vm.isMicrophoneSilent) vm.isMicrophoneSilent = true;
    if (!silentInputPolicy.shouldReclaim(silentFor, this.silenceReclaimAttempts)) return false;
    this.silenceReclaimAttempts += 1;
    const attempts = this.silenceReclaimAttempts;
    const wasWarning = vm.isMicrophoneSilent;
    this.stopMicrophoneEngine();
    this.silenceReclaimAttempts = attempts;
    vm.isMicrophoneSilent = wasWarning;
    void this.setupMicrophoneEngine().catch(() => this.recoverMicrophoneCapture());
    return true;
  }

  /** `retryMicrophoneCaptureAfterDeviceChange`, the Retry microphone action. */
  retryMicrophoneCapture(): void {
    this.recoverMicrophoneCapture();
  }

  /** `recoverMicrophoneCaptureAfterDeviceChange`: rebuilds the microphone socket and engine together. */
  private recoverMicrophoneCapture(): void {
    const vm = this.session.vm;
    if (!vm.isRecording || !vm.enableMicrophone || this.inputRecovery !== null) return;
    const superseded = this.sockets.pendingMicrophoneRecovery;
    const generation = this.sockets.supersedeMicrophoneRecovery();
    this.sockets.cancelSocket('Microphone');
    this.sockets.microphoneReconnectInFlight = true;
    vm.microphoneInputRecoveryState = { kind: 'reconnecting' };
    vm.statusMessage = 'Microphone changed. Reconnecting...';
    if (!this.isSystemAudioCaptureActive) vm.connectionState = 'connecting';
    const recovery = (async () => {
      try {
        await superseded;
        if (!this.sockets.isCurrentMicrophoneGeneration(generation) || !vm.isRecording) return;
        this.stopMicrophoneEngine();
        this.sockets.cancelSocket('Microphone');
        try {
          await this.sockets.reconnectMicrophone(generation);
          if (!this.sockets.isCurrentMicrophoneGeneration(generation) || !vm.isRecording) return;
          if (!vm.isCapturePaused) await this.setupMicrophoneEngine();
          vm.microphoneInputRecoveryState = { kind: 'idle' };
          vm.connectionState = 'recording';
          vm.statusMessage = this.startup.recordingStatusMessage();
        } catch (err) {
          if (!this.sockets.isCurrentMicrophoneGeneration(generation) || !vm.isRecording) return;
          this.stopMicrophoneEngine();
          vm.microphoneInputRecoveryState = { kind: 'failed', message: errorMessage(err) };
          vm.connectionState = this.isSystemAudioCaptureActive ? 'recording' : 'error';
          vm.statusMessage = MICROPHONE_UNAVAILABLE_STATUS;
        }
      } finally {
        if (this.sockets.isCurrentMicrophoneGeneration(generation)) {
          this.sockets.microphoneReconnectInFlight = false;
          this.inputRecovery = null;
        }
      }
    })();
    this.inputRecovery = recovery;
  }

  dismissAutoEnd(): void {
    this.autoEnd.dismiss();
  }
}
