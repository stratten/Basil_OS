import type { BackendApiClient } from '../backend/backendApiClient';
import type { MicrophoneCapture } from '../nativeHelper/microphoneCapture';
import { MicrophoneStartupCanceledError } from '../nativeHelper/microphoneCapture';
import type { ReasoningModelCatalog } from '../models/reasoningModels';
import {
  COLLAPSED_RESULT_SIZE,
  modalityWindowSize,
  parseCompletionSettings,
  persistedResultSize,
  requestErrorMessage,
  UNREADABLE_DATA_MESSAGE,
  type AssistantSessionInputMode,
  type AssistantSessionPasteOutcome,
  type AssistantSessionStatus,
  type CompletionSettings,
  type ModelInfo,
  type Size,
  type TextSelection,
} from './assistantSessionLogic';

export type { ModelInfo, TextSelection };
import {
  cancelOperation,
  discardRefinementRecordingForTypedInput,
  enterRefinementMode,
  processRefinementAudio,
  processRefinementText,
  runCompletionPaste,
  saveAsSample,
  startAssistantSessionFlowFromSetup,
  startRefinementRecording,
  streamAssistantOutput,
} from './assistantSessionStreaming';

export interface AssistantSessionModelDeps {
  api: BackendApiClient;
  microphone: MicrophoneCapture;
  detectSelection: () => Promise<TextSelection>;
  frontmostProcessId: () => Promise<number | null>;
  activateAndAwaitFrontmost: (pid: number) => Promise<boolean>;
  pasteOutput: (text: string) => Promise<void>;
  isProcessRunning: (pid: number) => boolean;
  basilProcessId: number;
  loadModelCatalog: () => Promise<ReasoningModelCatalog>;
  recordingChanged: (isRecording: boolean) => void;
  historyChanged: () => void;
}

/** Port of `AssistantSessionViewModel`: one Dill session's state and its run, refinement, editing, and paste flows. */
export class AssistantSessionModel {
  ocrStatus: AssistantSessionStatus = 'idle';
  transcriptionStatus: AssistantSessionStatus = 'idle';
  assistantSessionStatus: AssistantSessionStatus = 'idle';
  errorMessage: string | null = null;
  combinedResult = '';
  assistantOutput = '';
  thinkingContent: string | null = null;
  isRecording = false;
  audioLevel = 0;
  elapsedSeconds = 0;
  transcriptionText = '';
  transcriptionProgressMessage: string | null = null;
  transcriptionProgressFraction: number | null = null;
  shouldPersistUI = false;
  isResultChromeCollapsed = false;
  hasTextSelection = false;
  selectionContext: TextSelection | null = null;
  detectedApplicationName: string | null = null;
  pasteSourceProcessId: number | null = null;
  pasteSourceApplicationName: string | null = null;
  pasteDecision: string | null = null;
  pasteOutcome: AssistantSessionPasteOutcome | null = null;
  pasteTargetApplicationName: string | null = null;
  isRefinementMode = false;
  iterationCount = 0;
  showRefinementIndicator = false;
  typedRefinementRequestSerial = 0;
  initialRequest = '';
  currentRequest = '';
  inputMode: AssistantSessionInputMode = 'speak';
  typedInstruction = '';
  typedInputSubmissionRequested = false;
  inputCommitted = false;
  selectedModelId: string | null = null;
  availableModels: ModelInfo[] = [];
  localModels: ModelInfo[] = [];
  apiModels: ModelInfo[] = [];
  useApiModels = false;
  isLoadingModels = false;
  sampleSaved = false;
  savingSample = false;
  isEditMode = false;
  editableContent = '';
  ocrText: string | null = null;
  sessionId: string | null = null;
  isCanceled = false;
  expandedResultSize: Size = { width: 520, height: 250 };
  currentIdealSize: Size = { width: 400, height: 400 };

  onChange: () => void = () => {};
  onMeter: (level: number) => void = () => {};
  onSizeRequest: (size: Size) => void = () => {};
  onCloseRequest: () => void = () => {};
  onMinimize: () => void = () => {};
  onSetPinned: (pinned: boolean) => void = () => {};

  private lastRecordingData: Buffer | null = null;
  private commitWaiters: Array<() => void> = [];
  private readonly controllers = new Set<AbortController>();
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private disposed = false;

  constructor(readonly deps: AssistantSessionModelDeps) {
    this.unsubscribers.push(
      deps.microphone.onLevel((level) => {
        if (!this.isRecording) return;
        this.audioLevel = level;
        this.onMeter(level);
      }),
      deps.microphone.onInterrupted(() => this.setRecording(false)),
    );
  }

  changed(): void {
    if (!this.disposed) this.onChange();
  }

  /** A request that `cancelOperation` and `dispose` abort. */
  newRequestSignal(): AbortSignal {
    const controller = new AbortController();
    this.controllers.add(controller);
    controller.signal.addEventListener('abort', () => this.controllers.delete(controller), { once: true });
    return controller.signal;
  }

  releaseRequestSignal(signal: AbortSignal): void {
    for (const controller of this.controllers) if (controller.signal === signal) this.controllers.delete(controller);
  }

  setInputCommitted(committed: boolean): void {
    this.inputCommitted = committed;
    if (committed) for (const resolve of this.commitWaiters.splice(0)) resolve();
    this.changed();
  }

  /** `awaitInputCommit`: consumes the commit latch, waking early on cancel. */
  private async awaitInputCommit(): Promise<void> {
    if (!this.inputCommitted) {
      await new Promise<void>((resolve) => this.commitWaiters.push(resolve));
      if (this.isCanceled) return;
    }
    this.inputCommitted = false;
  }

  // Recording

  private setRecording(recording: boolean): void {
    if (this.isRecording === recording) return;
    this.isRecording = recording;
    if (this.elapsedTimer) clearInterval(this.elapsedTimer);
    this.elapsedTimer = null;
    if (recording) {
      const started = Date.now();
      this.elapsedSeconds = 0;
      this.elapsedTimer = setInterval(() => {
        this.elapsedSeconds = Math.floor((Date.now() - started) / 1000);
        this.changed();
      }, 1000);
    } else {
      this.audioLevel = 0;
    }
    this.deps.recordingChanged(recording);
    this.changed();
  }

  /** `audioCaptureService.startRecording`: resolves once audio is flowing; a stop during startup is not an error. */
  async startRecording(): Promise<void> {
    this.lastRecordingData = null;
    try {
      await this.deps.microphone.start('assistantSession');
    } catch (error) {
      if (error instanceof MicrophoneStartupCanceledError) return;
      throw error;
    }
    if (this.disposed || this.isCanceled) {
      this.deps.microphone.stop();
      return;
    }
    this.setRecording(true);
  }

  /** `audioCaptureService.stopRecording(sendAudioData:)`. */
  stopAudio(keepAudio: boolean): void {
    const audio = this.deps.microphone.stop();
    this.lastRecordingData = keepAudio ? audio : null;
    this.setRecording(false);
  }

  recordedAudio(): Buffer | null {
    return this.lastRecordingData;
  }

  /** `stopRecording`: the hotkey or stop button commits the spoken input, or sends a refinement. */
  stopRecording(): void {
    this.stopAudio(true);
    if (!this.isRefinementMode) this.setInputCommitted(true);
    if (this.isRefinementMode) void this.processRefinementAudio();
  }

  // Models

  /** `loadModelsIfNeeded`. */
  async loadModelsIfNeeded(): Promise<void> {
    if (this.availableModels.length > 0 || this.isLoadingModels) return;
    this.isLoadingModels = true;
    this.changed();
    const catalog = await this.deps.loadModelCatalog();
    const toInfo = (model: ModelInfo): ModelInfo => ({ id: model.id, displayName: model.displayName, isApiModel: model.isApiModel });
    this.availableModels = catalog.models.map(toInfo);
    this.localModels = this.availableModels.filter((model) => !model.isApiModel);
    this.apiModels = this.availableModels.filter((model) => model.isApiModel);
    if (catalog.settings) {
      this.useApiModels = catalog.settings.useApiModels;
      this.selectedModelId = catalog.recommendedModelId;
    } else {
      this.selectedModelId = null;
    }
    this.isLoadingModels = false;
    this.changed();
  }

  selectModel(modelId: string): void {
    this.selectedModelId = modelId;
    this.changed();
  }

  // Input mode and sizing

  /** `switchInputMode(to:)`: allowed only until the input is committed. */
  async switchInputMode(mode: AssistantSessionInputMode): Promise<void> {
    if (this.inputCommitted || mode === this.inputMode) return;
    if (mode === 'type') {
      this.stopAudio(false);
      this.transcriptionText = '';
      if (this.transcriptionStatus === 'running') this.transcriptionStatus = 'idle';
      this.inputMode = 'type';
      this.typedInstruction = '';
      this.typedInputSubmissionRequested = false;
    } else {
      this.inputMode = 'speak';
      this.typedInstruction = '';
      this.typedInputSubmissionRequested = false;
      if (this.sessionId === null) {
        this.transcriptionStatus = 'running';
        this.publishWidgetSizeForCurrentModality();
        return;
      }
      try {
        await this.startRecording();
        this.transcriptionStatus = 'running';
      } catch (error) {
        if (!this.isCanceled) {
          this.transcriptionStatus = 'failed';
          this.errorMessage = `Failed to start recording: ${requestErrorMessage(error)}`;
        }
      }
    }
    this.publishWidgetSizeForCurrentModality();
  }

  publishWidgetSizeForCurrentModality(): void {
    this.currentIdealSize = modalityWindowSize(this.inputMode, this.inputCommitted);
    this.changed();
    this.onSizeRequest(this.currentIdealSize);
  }

  /** `setResultChromeCollapsed`. */
  setResultChromeCollapsed(collapsed: boolean): void {
    this.isResultChromeCollapsed = collapsed;
    this.changed();
    this.onSizeRequest(collapsed ? COLLAPSED_RESULT_SIZE : this.expandedResultSize);
  }

  /** `updateIdealSizes(shouldPersist: true)`, used when a history entry reopens. */
  applyPersistedSizes(): void {
    const sized = persistedResultSize(this.assistantOutput);
    this.currentIdealSize = sized.window;
    this.expandedResultSize = sized.window;
    this.onSizeRequest(this.isResultChromeCollapsed ? COLLAPSED_RESULT_SIZE : sized.window);
  }

  // Main flow

  /** `startAssistantSessionFlow(activityImagePath:preDetectedSelection:)`. */
  async startAssistantSessionFlow(imagePath: string, preDetectedSelection: TextSelection | null): Promise<void> {
    if (this.isCanceled) return;
    Object.assign(this, {
      ocrStatus: 'idle', transcriptionStatus: 'idle', assistantSessionStatus: 'idle', errorMessage: null, combinedResult: '', assistantOutput: '',
      thinkingContent: null, transcriptionText: '', ocrText: null, sessionId: null, sampleSaved: false, savingSample: false, typedInstruction: '',
      typedInputSubmissionRequested: false, inputCommitted: false,
    });
    this.selectionContext = preDetectedSelection ?? (await this.deps.detectSelection());
    this.hasTextSelection = this.selectionContext.hasSelection;
    this.ocrStatus = 'running';
    this.transcriptionStatus = 'running';
    this.changed();

    await this.streamStart(imagePath);
    if (this.isCanceled) return;
    await this.awaitInputCommit();
    this.transcriptionStatus = 'completed';
    this.changed();
    if (this.isCanceled) return;
    const sessionId = this.sessionId;
    if (!sessionId) {
      this.fail('No session ID available for this upload.');
      return;
    }
    this.assistantSessionStatus = 'running';
    this.changed();
    if (this.inputMode === 'speak') {
      const audio = this.lastRecordingData;
      if (!audio || audio.length === 0) {
        this.fail('No audio was recorded.');
        return;
      }
      await this.upload(sessionId, { audio });
    } else {
      const instruction = this.typedInstruction.trim();
      await this.upload(sessionId, { instruction: instruction || null });
    }
  }

  startAssistantSessionFlowFromSetup(instruction: string, contextText: string, modelId: string | null): Promise<void> {
    return startAssistantSessionFlowFromSetup(this, instruction, contextText, modelId);
  }

  /** `applyRehydratedState`: a history entry reopened as a completed session, ready to refine. */
  applyRehydratedState(resume: { sessionId: string; outputText: string; userRequest: string | null; contextText: string | null }): void {
    Object.assign(this, {
      sessionId: resume.sessionId, assistantOutput: resume.outputText, transcriptionText: resume.userRequest ?? '', ocrText: resume.contextText,
      assistantSessionStatus: 'completed', transcriptionStatus: 'completed', ocrStatus: 'completed', errorMessage: null, shouldPersistUI: true,
    });
    this.applyPersistedSizes();
    this.changed();
  }

  private fail(message: string): void {
    if (this.isCanceled) return;
    this.assistantSessionStatus = 'failed';
    this.errorMessage = message;
    this.changed();
  }

  /** The `/assistant-sessions/start` stream: the first line names the session (and starts the microphone in speak mode); the line carrying `ocr_text` ends it. */
  private async streamStart(imagePath: string): Promise<void> {
    const signal = this.newRequestSignal();
    let failure: string | null = null;
    let first = true;
    try {
      const result = await this.deps.api.postStreamLines(
        '/assistant-sessions/start',
        { image_path: imagePath },
        (line) => {
          if (this.isCanceled) return false;
          if (!line.trim()) return true;
          let chunk: { session_id?: unknown; ocr_text?: unknown };
          try {
            chunk = JSON.parse(line) as typeof chunk;
          } catch {
            failure = UNREADABLE_DATA_MESSAGE;
            return false;
          }
          if (first) {
            first = false;
            if (typeof chunk.session_id !== 'string') {
              failure = UNREADABLE_DATA_MESSAGE;
              return false;
            }
            this.sessionId = chunk.session_id;
            if (this.inputMode === 'speak') void this.startSpeakRecording();
          }
          if (typeof chunk.ocr_text === 'string') {
            this.ocrText = chunk.ocr_text;
            this.ocrStatus = 'completed';
            this.changed();
            return false;
          }
          return true;
        },
        { signal, accept: '*/*', idleTimeoutMs: 60_000 },
      );
      if (result.aborted) return;
      if (result.status < 200 || result.status > 299) failure = `Backend OCR API error: HTTP ${result.status}`;
    } catch (error) {
      failure = requestErrorMessage(error);
    } finally {
      this.releaseRequestSignal(signal);
    }
    if (failure !== null && !this.isCanceled) {
      this.ocrStatus = 'failed';
      this.errorMessage = failure;
      this.assistantSessionStatus = 'failed';
      this.changed();
    }
  }

  private async startSpeakRecording(): Promise<void> {
    if (this.isCanceled) return;
    try {
      await this.startRecording();
    } catch (error) {
      if (this.isCanceled) return;
      this.transcriptionStatus = 'failed';
      this.errorMessage = `Failed to start recording: ${requestErrorMessage(error)}`;
      this.changed();
    }
  }

  /** `uploadAudioAndStreamAssistantSession` and `uploadInstructionTextAndStreamAssistantSession`: one multipart route, then the NDJSON answer. */
  private async upload(sessionId: string, input: { audio?: Buffer; instruction?: string | null }): Promise<void> {
    if (this.isCanceled) return;
    const form = new FormData();
    const selection = this.selectionContext;
    if (selection?.hasSelection) {
      form.append(
        'text_selection',
        JSON.stringify({
          has_selection: selection.hasSelection,
          selected_text: selection.selectedText,
          containing_text: selection.containingText,
          application_name: selection.applicationName,
          confidence: selection.confidence,
        }),
      );
    }
    if (input.instruction) form.append('instruction_text', input.instruction);
    if (this.selectedModelId) form.append('model_id', this.selectedModelId);
    if (input.audio) form.append('audio_file', new Blob([new Uint8Array(input.audio)], { type: 'audio/wav' }), 'audio.wav');
    const outcome = await streamAssistantOutput(this, `/assistant-sessions/${encodeURIComponent(sessionId)}/process-input`, form, {
      checkStatus: true,
      idleTimeoutMs: 600_000,
      incompleteMessage: 'The response ended before completion.',
      tracksRequest: false,
    });
    if (outcome.kind === 'error') {
      this.fail(outcome.message);
      return;
    }
    if (outcome.kind === 'completed') void this.handleAutoActions();
  }

  /** `handleAutoActions`: paste per the settings, then close only when something was pasted and close-on-insert is on. */
  async handleAutoActions(): Promise<void> {
    const settings = await this.loadCompletionSettings();
    if (!settings) {
      this.shouldPersistUI = true;
      this.changed();
      return;
    }
    const pasted = await runCompletionPaste(this, settings.pasteMode);
    const closeAfterPaste = pasted && settings.closeOnInsert;
    this.shouldPersistUI = !closeAfterPaste;
    this.changed();
    if (closeAfterPaste) this.onCloseRequest();
  }

  async loadCompletionSettings(): Promise<CompletionSettings | null> {
    try {
      return parseCompletionSettings(await this.deps.api.getJson<unknown>('/settings/models'));
    } catch {
      return null;
    }
  }

  // Refinement, editing, and cancel

  enterRefinementMode(): void {
    enterRefinementMode(this);
  }

  startRefinementRecording(): Promise<void> {
    return startRefinementRecording(this);
  }

  discardRefinementRecordingForTypedInput(): void {
    discardRefinementRecordingForTypedInput(this);
  }

  processRefinementAudio(): Promise<void> {
    return processRefinementAudio(this);
  }

  processRefinementText(text: string): Promise<void> {
    return processRefinementText(this, text);
  }

  /** `handleError`. */
  handleError(message: string): void {
    this.errorMessage = message;
    this.transcriptionStatus = 'failed';
    this.assistantSessionStatus = 'failed';
    this.changed();
  }

  enterEditMode(): void {
    if (this.assistantSessionStatus !== 'completed') return;
    this.isEditMode = true;
    this.editableContent = this.assistantOutput;
    this.changed();
  }

  cancelEditMode(): void {
    this.isEditMode = false;
    this.editableContent = '';
    this.changed();
  }

  applyEdits(content: string): void {
    this.editableContent = content;
    this.assistantOutput = content;
    this.isEditMode = false;
    this.changed();
  }

  saveAsSample(explicitContent: string | null): void {
    saveAsSample(this, explicitContent);
  }

  cancelOperation(): void {
    cancelOperation(this);
  }

  abortRequests(): void {
    for (const controller of [...this.controllers]) controller.abort();
    for (const resolve of this.commitWaiters.splice(0)) resolve();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const controller of [...this.controllers]) controller.abort();
    for (const resolve of this.commitWaiters.splice(0)) resolve();
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    if (this.isRecording || this.deps.microphone.isStarting) this.stopAudio(false);
    if (this.elapsedTimer) clearInterval(this.elapsedTimer);
    this.elapsedTimer = null;
  }
}
