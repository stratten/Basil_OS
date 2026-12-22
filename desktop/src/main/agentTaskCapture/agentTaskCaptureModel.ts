import { MicrophoneCaptureError, MicrophoneStartupCanceledError } from '../nativeHelper/microphoneCapture';

export type CaptureModality = 'voice' | 'text';

/** `AgentTaskCaptureViewModel.CapturePanelLayout`: sizes for 100% text. */
export const CAPTURE_PANEL_LAYOUT = {
  voiceWidth: 160,
  voiceBaseHeight: 206,
  voiceReferenceModeMinHeight: 206,
  textWidth: 280,
  textBaseHeight: 235,
  referenceHeaderHeight: 12,
  referenceRowHeight: 18,
  referenceRowSpacing: 2,
  referenceContainerVerticalPadding: 10,
  referenceSectionTopSpacing: 6,
  maxVisibleReferenceRows: 3,
} as const;

const TOTAL_DURATION_SECONDS = 10;
const TIMER_INTERVAL_MS = 100;
const AUDIO_UPLOAD_TIMEOUT_MS = 30_000;
const TEXT_SUBMIT_TIMEOUT_MS = 60_000;
const RAW_AUDIO_FAILURE_PREFIX = 'Error processing agent-task audio';

export interface CaptureMicrophone {
  start(owner: string): Promise<void>;
  stop(): Buffer;
  onLevel(listener: (level: number) => void): () => void;
}

export interface ProvisionalFailure {
  agentTaskId: string;
  reason: string;
  message: string;
  rootTaskId?: string;
  previousTaskId?: string;
}

export interface CaptureModelApi {
  getJson<T>(routePath: string, timeoutMs?: number): Promise<T>;
  postJson<T>(routePath: string, body?: unknown, timeoutMs?: number): Promise<T>;
  postMultipart(routePath: string, form: FormData, timeoutMs?: number): Promise<{ status: number; data: unknown }>;
}

export interface AgentTaskCaptureModelDeps {
  api: CaptureModelApi;
  microphone: CaptureMicrophone;
  /** `AudioCaptureService.blockingRecordingOwners()`. */
  blockingOwners: () => string[];
  pathExists: (path: string) => boolean;
  /** The `RecordingStateChanged` notification with `source: "agentTask"`, which arms and disarms Escape. */
  recordingStateChanged: (isRecording: boolean) => void;
  /** The `AgentTaskProvisionalFailed` notification. */
  provisionalFailed: (failure: ProvisionalFailure) => void;
  now?: () => number;
}

export interface CaptureModelOptions {
  rootTaskId?: string | null;
  previousTaskId?: string | null;
  preGeneratedAgentTaskId?: string | null;
  initialModality?: CaptureModality;
}

/** `CaptureSnapshot` without the controller's revision, drag flag, and hotkey label. */
export interface CaptureModelState {
  inputModality: CaptureModality;
  isCapturing: boolean;
  hasCompleted: boolean;
  statusMessage: string;
  wordsDetected: string[];
  silenceDetectionActive: boolean;
  silenceRemaining: number;
  useIntelligentCapture: boolean;
  progressPercentage: number;
  remainingSeconds: number;
  textPrompt: string;
  isSubmittingTextPrompt: boolean;
  selectedModelId: string | null;
  referencePaths: string[];
}

/** `AgentTaskFollowUpCaptureSnapshot`. */
export interface FollowUpCaptureSnapshot {
  words: string;
  audioLevel: number;
  silenceSecondsRemaining: number;
}

/** The message the backend wrote for the person in a failed audio request's `detail`, as `plainBackendFailureMessage(from:)`. */
export function plainBackendFailureMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const detail = (data as { detail?: unknown }).detail;
  if (typeof detail !== 'string') return null;
  const trimmed = detail.trim();
  if (!trimmed || trimmed.startsWith(RAW_AUDIO_FAILURE_PREFIX)) return null;
  return trimmed;
}

/** The provisional-failure reason for a `success: false` or `processed: false` body. */
export function unprocessedAudioReason(message: string): string {
  const lowered = message.toLowerCase();
  if (lowered.includes('no speech')) return 'no_speech';
  if (lowered.includes('cancel')) return 'canceled';
  return 'backend_failure';
}

/** `calculatedReferenceSectionHeight()`. */
export function referenceSectionHeight(referenceCount: number): number {
  if (referenceCount <= 0) return 0;
  const L = CAPTURE_PANEL_LAYOUT;
  const visibleRows = Math.min(referenceCount, L.maxVisibleReferenceRows);
  return L.referenceSectionTopSpacing + L.referenceHeaderHeight + L.referenceContainerVerticalPadding + visibleRows * L.referenceRowHeight + Math.max(0, visibleRows - 1) * L.referenceRowSpacing;
}

/** `requestCapturePanelResizeForCurrentState()`: the panel size for a mode and a number of attached references, at 100% text. */
export function capturePanelSize(isTextEntryMode: boolean, referenceCount: number): { width: number; height: number } {
  const L = CAPTURE_PANEL_LAYOUT;
  const referenceHeight = referenceSectionHeight(referenceCount);
  if (isTextEntryMode) return { width: L.textWidth, height: L.textBaseHeight + referenceHeight };
  if (referenceHeight > 0) return { width: L.voiceWidth, height: Math.max(L.voiceBaseHeight, L.voiceReferenceModeMinHeight) + referenceHeight };
  return { width: L.voiceWidth, height: L.voiceBaseHeight };
}

/**
 * Port of `AgentTaskCaptureViewModel` and its extensions (lifecycle, text entry, audio submission, WebSocket feedback, reference materials, layout). One instance per capture: the capture window's new-task capture, or one inline follow-up recording.
 */
export class AgentTaskCaptureModel {
  readonly rootTaskId: string | null;
  readonly previousTaskId: string | null;
  preGeneratedAgentTaskId: string | null;

  isCapturing = false;
  remainingSeconds = TOTAL_DURATION_SECONDS;
  progressPercentage = 1;
  audioLevel = 0;
  statusMessage = 'Listening for request...';
  wordsDetected: string[] = [];
  silenceDetectionActive = false;
  silenceRemaining = 0;
  readonly useIntelligentCapture = true;
  isTextEntryMode = false;
  textPrompt = '';
  isSubmittingTextPrompt = false;
  selectedAgentTaskModelId: string | null = null;
  referencePaths: string[] = [];
  hasCompleted = false;

  onChange: () => void = () => {};
  onAudioLevel: (level: number) => void = () => {};
  onSizeRequest: (size: { width: number; height: number }) => void = () => {};
  onCaptureComplete: () => void = () => {};
  onCaptureCanceled: () => void = () => {};

  private pendingInitialModality: CaptureModality;
  private startTime: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly unsubscribeLevel: () => void;
  private disposed = false;

  constructor(
    private readonly deps: AgentTaskCaptureModelDeps,
    options: CaptureModelOptions = {},
  ) {
    this.rootTaskId = options.rootTaskId ?? null;
    this.previousTaskId = options.previousTaskId ?? null;
    this.preGeneratedAgentTaskId = options.preGeneratedAgentTaskId ?? null;
    this.pendingInitialModality = options.initialModality ?? 'voice';
    this.unsubscribeLevel = deps.microphone.onLevel((level) => {
      this.audioLevel = level;
      this.onAudioLevel(level);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimer();
    this.unsubscribeLevel();
  }

  get state(): CaptureModelState {
    return {
      inputModality: this.isTextEntryMode ? 'text' : 'voice',
      isCapturing: this.isCapturing,
      hasCompleted: this.hasCompleted,
      statusMessage: this.statusMessage,
      wordsDetected: [...this.wordsDetected],
      silenceDetectionActive: this.silenceDetectionActive,
      silenceRemaining: this.silenceRemaining,
      useIntelligentCapture: this.useIntelligentCapture,
      progressPercentage: this.progressPercentage,
      remainingSeconds: this.remainingSeconds,
      textPrompt: this.textPrompt,
      isSubmittingTextPrompt: this.isSubmittingTextPrompt,
      selectedModelId: this.selectedAgentTaskModelId,
      referencePaths: [...this.referencePaths],
    };
  }

  /** `followUpCaptureSnapshots`: the countdown is reported only while the backend says it is counting. */
  get followUpSnapshot(): FollowUpCaptureSnapshot {
    return {
      words: this.wordsDetected.join(' '),
      audioLevel: this.audioLevel,
      silenceSecondsRemaining: this.silenceDetectionActive ? Math.max(0, this.silenceRemaining) : 0,
    };
  }

  // MARK: - Lifecycle

  startCapture(): void {
    const initialModality = this.pendingInitialModality;
    this.pendingInitialModality = 'voice';
    if (initialModality === 'text') {
      this.startInTextEntryMode();
      return;
    }

    const blockingOwner = this.deps.blockingOwners()[0];
    if (blockingOwner) {
      this.statusMessage = `Microphone in use by ${blockingOwner}. Switch to text entry or finish that recording.`;
      this.hasCompleted = false;
      this.changed();
      return;
    }

    this.isCapturing = true;
    this.remainingSeconds = TOTAL_DURATION_SECONDS;
    this.progressPercentage = 1;
    this.startTime = this.now();
    this.hasCompleted = false;
    this.deps.recordingStateChanged(true);
    this.wordsDetected = [];
    this.silenceDetectionActive = false;
    this.silenceRemaining = 0;
    if (this.useIntelligentCapture) {
      this.statusMessage = 'Say what you need.';
    } else {
      this.statusMessage = 'Listening for request...';
      this.startTimer();
    }
    this.changed();

    void this.deps.microphone.start('agentTask').catch((error: unknown) => {
      if (error instanceof MicrophoneStartupCanceledError) return;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof MicrophoneCaptureError && message.startsWith('Microphone is already in use')) {
        this.stopCapture(false);
        this.statusMessage = `${message} Switch to text entry or finish that recording.`;
        this.hasCompleted = false;
        this.changed();
        return;
      }
      this.statusMessage = 'Microphone error';
      this.cancelCapture();
    });

    void this.transcriptionUnavailableMessage().then((message) => {
      if (!message || this.disposed || !this.isCapturing || this.hasCompleted) return;
      this.stopCapture(false);
      this.statusMessage = message;
      this.changed();
    });
  }

  cancelCapture(): void {
    if (this.hasCompleted) return;
    this.hasCompleted = true;
    this.stopCapture(false);
    void this.deps.api.postJson('/api/v1/voice-listener/stop-agent-task-capture', { reason: 'client_cancel' }, 10_000).catch(() => {});
    this.statusMessage = 'Canceled';
    this.changed();
    this.onCaptureCanceled();
  }

  /** Stops a capture for a hotkey press the backend never accepted, without posting `stop-agent-task-capture`. */
  cancelCaptureWithoutBackendNotification(): void {
    if (this.hasCompleted) return;
    this.hasCompleted = true;
    this.stopCapture(false);
    this.statusMessage = 'Canceled';
    this.changed();
    this.onCaptureCanceled();
  }

  completeCapture(): void {
    if (this.hasCompleted) return;
    this.hasCompleted = true;
    this.stopCapture(true);
    this.statusMessage = 'Processing task...';
    this.changed();
    this.onCaptureComplete();
  }

  stopCapture(shouldProcessAudio: boolean): void {
    this.isCapturing = false;
    this.clearTimer();
    this.audioLevel = 0;
    this.deps.recordingStateChanged(false);
    const audio = this.deps.microphone.stop();
    if (shouldProcessAudio && audio.length > 0) void this.processFinalAgentTaskAudio(audio);
    this.changed();
  }

  // MARK: - Text entry

  enterTextEntryMode(): void {
    this.isCapturing = false;
    this.clearTimer();
    this.deps.microphone.stop();
    this.deps.recordingStateChanged(false);
    this.isTextEntryMode = true;
    this.textPrompt = '';
    this.statusMessage = 'Type your request';
    this.changed();
    this.requestPanelResize();
  }

  enterVoiceMode(): void {
    if (!this.isTextEntryMode) return;
    this.isTextEntryMode = false;
    this.textPrompt = '';
    this.isSubmittingTextPrompt = false;
    this.resetFeedback();
    this.requestPanelResize();
    this.startCapture();
  }

  setTextPrompt(text: string): void {
    this.textPrompt = text;
  }

  async submitTextPrompt(modelId: string | null): Promise<void> {
    const agentTaskText = this.textPrompt.trim();
    if (!agentTaskText) return;
    this.isSubmittingTextPrompt = true;
    this.statusMessage = 'Processing request...';
    this.changed();
    const payload: Record<string, unknown> = { agent_task: agentTaskText };
    if (this.preGeneratedAgentTaskId) payload.agent_task_id = this.preGeneratedAgentTaskId;
    if (this.rootTaskId) payload.root_task_id = this.rootTaskId;
    if (this.previousTaskId) payload.previous_task_id = this.previousTaskId;
    if (this.referencePaths.length > 0) payload.reference_paths = [...this.referencePaths];
    if (modelId) payload.model_id = modelId;
    void this.deps.api.postJson('/api/v1/agent-tasks/process', payload, TEXT_SUBMIT_TIMEOUT_MS).catch((error: unknown) => {
      // eslint-disable-next-line no-console
      console.error(`[AGENT_TASK] Text request background request failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    this.isSubmittingTextPrompt = false;
    this.statusMessage = 'Request submitted';
    this.hasCompleted = true;
    this.changed();
    this.onCaptureComplete();
  }

  // MARK: - References

  addReferencePaths(paths: string[]): void {
    const additions: string[] = [];
    for (const raw of paths) {
      if (!raw || this.referencePaths.includes(raw) || additions.includes(raw) || !this.deps.pathExists(raw)) continue;
      additions.push(raw);
    }
    if (additions.length === 0) return;
    this.referencePaths = [...this.referencePaths, ...additions];
    this.changed();
    this.requestPanelResize();
  }

  removeReferencePath(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.referencePaths.length) return;
    this.referencePaths = this.referencePaths.filter((_, i) => i !== index);
    this.changed();
    this.requestPanelResize();
  }

  requestPanelResize(): void {
    this.onSizeRequest(capturePanelSize(this.isTextEntryMode, this.referencePaths.length));
  }

  // MARK: - WebSocket feedback

  /** `handleWebSocketEvent`: word, silence, and intelligent-capture completion events. */
  handleBackendEvent(eventType: string, json: Record<string, unknown>): void {
    const data = json.data && typeof json.data === 'object' ? (json.data as Record<string, unknown>) : null;
    if (!data) return;
    switch (eventType) {
      case 'agent_task_word_detected': {
        if (!Array.isArray(data.words)) return;
        const words = data.words.filter((w): w is string => typeof w === 'string');
        this.wordsDetected = words.slice(-5);
        if (!this.silenceDetectionActive) this.statusMessage = `Listening... ${words.slice(-3).join(' ')}`;
        this.changed();
        return;
      }
      case 'agent_task_silence_progress': {
        if (typeof data.remaining_time !== 'number') return;
        if (data.counting === false) {
          this.silenceDetectionActive = false;
          this.silenceRemaining = 0;
          this.statusMessage = 'Listening...';
          this.changed();
          return;
        }
        this.silenceDetectionActive = true;
        this.silenceRemaining = data.remaining_time;
        this.statusMessage = data.remaining_time > 1 ? `Finishing in ${Math.ceil(data.remaining_time)}s...` : 'Finishing...';
        this.changed();
        return;
      }
      case 'agent_task_capture_complete':
        if (typeof data.reason !== 'string') return;
        this.statusMessage = 'Processing request...';
        this.completeCapture();
        return;
      default:
        return;
    }
  }

  // MARK: - Private

  private startInTextEntryMode(): void {
    this.isCapturing = false;
    this.hasCompleted = false;
    this.clearTimer();
    this.resetFeedback();
    this.isTextEntryMode = true;
    this.textPrompt = '';
    this.isSubmittingTextPrompt = false;
    this.statusMessage = 'Type your request';
    this.changed();
    this.requestPanelResize();
  }

  private resetFeedback(): void {
    this.wordsDetected = [];
    this.silenceDetectionActive = false;
    this.silenceRemaining = 0;
    this.audioLevel = 0;
    this.progressPercentage = 1;
    this.remainingSeconds = TOTAL_DURATION_SECONDS;
  }

  private startTimer(): void {
    this.clearTimer();
    this.timer = setInterval(() => this.updateTimer(), TIMER_INTERVAL_MS);
  }

  private clearTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private updateTimer(): void {
    if (this.startTime === null || !this.isCapturing) return;
    const elapsed = (this.now() - this.startTime) / 1000;
    const remaining = Math.max(0, TOTAL_DURATION_SECONDS - elapsed);
    this.remainingSeconds = Math.ceil(remaining);
    this.progressPercentage = remaining / TOTAL_DURATION_SECONDS;
    if (remaining <= 0) {
      this.completeCapture();
      return;
    }
    if (remaining <= 3) this.statusMessage = 'Finishing up...';
    this.changed();
  }

  private async transcriptionUnavailableMessage(): Promise<string | null> {
    try {
      const readiness = await this.deps.api.getJson<{ ready?: unknown; message?: unknown }>('/transcription/readiness');
      if (readiness?.ready !== false) return null;
      const message = typeof readiness.message === 'string' ? readiness.message.trim() : '';
      return message || null;
    } catch {
      return null;
    }
  }

  /** `processFinalAgentTaskAudio(audioData:)`: the raw 16 kHz float32 recording as `agentTask.wav`, with the task-thread fields. */
  private async processFinalAgentTaskAudio(audio: Buffer): Promise<void> {
    const form = new FormData();
    form.append('audio_file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'agentTask.wav');
    if (this.preGeneratedAgentTaskId) form.append('agent_task_id', this.preGeneratedAgentTaskId);
    if (this.rootTaskId) form.append('root_task_id', this.rootTaskId);
    if (this.previousTaskId) form.append('previous_task_id', this.previousTaskId);
    if (this.selectedAgentTaskModelId) form.append('model_id', this.selectedAgentTaskModelId);
    if (this.referencePaths.length > 0) form.append('reference_paths', JSON.stringify(this.referencePaths));
    try {
      const response = await this.deps.api.postMultipart('/api/v1/agent-tasks/process-audio', form, AUDIO_UPLOAD_TIMEOUT_MS);
      if (response.status < 200 || response.status > 299) {
        const plain = plainBackendFailureMessage(response.data);
        const failureMessage = plain ?? `Task processing API error: HTTP ${response.status}`;
        this.postProvisionalFailure('http_error', failureMessage);
        if (plain) this.postProvisionalFailure('http_error', plain);
        else this.postProvisionalFailure('network_error', `Failed to deliver audio to backend: ${failureMessage}`);
        return;
      }
      const body = response.data && typeof response.data === 'object' ? (response.data as Record<string, unknown>) : null;
      if (!body) return;
      const success = typeof body.success === 'boolean' ? body.success : true;
      const processed = typeof body.processed === 'boolean' ? body.processed : true;
      if (!success || !processed) {
        const message = typeof body.message === 'string' ? body.message : 'Audio could not be processed.';
        this.postProvisionalFailure(unprocessedAudioReason(message), message);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.postProvisionalFailure('network_error', `Failed to deliver audio to backend: ${message}`);
    }
  }

  private postProvisionalFailure(reason: string, message: string): void {
    const agentTaskId = this.preGeneratedAgentTaskId;
    if (!agentTaskId) return;
    this.deps.provisionalFailed({
      agentTaskId,
      reason,
      message,
      ...(this.rootTaskId ? { rootTaskId: this.rootTaskId } : {}),
      ...(this.previousTaskId ? { previousTaskId: this.previousTaskId } : {}),
    });
  }

  private changed(): void {
    if (!this.disposed) this.onChange();
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }
}
