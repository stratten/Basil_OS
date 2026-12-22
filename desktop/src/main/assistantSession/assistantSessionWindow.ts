import { screen, type BrowserWindow } from 'electron';
import type { BasilThemePayload } from '../appearance/themeCoordinator';
import type { WindowManager } from '../windows/windowManager';
import {
  anchoredResizeFrame,
  bubbleMode,
  clampedResizeTarget,
  DEFAULT_WIDGET_SIZE,
  sameSize,
  snapshotSignature,
  topRightFrame,
  type AssistantSessionStatus,
  type Frame,
  type ModelInfo,
  type Size,
} from './assistantSessionLogic';
import { AssistantSessionModel, type AssistantSessionModelDeps } from './assistantSessionModel';

const WINDOW_KIND = 'assistantSession';
const PROTOCOL_VERSION = 1;
const EVENT_GLOBAL = 'window.basilAssistantSession.onEvent';
const SNAPSHOT_DEBOUNCE_MS = 16;
const SEEDED_START_DELAY_MS = 150;

function isWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** `SetupAssistantSessionTerminalOutcome`. */
export interface AssistantSessionTerminalOutcome {
  sessionId: string | null;
  status: 'completed' | 'failed';
  resultText: string | null;
  errorMessage: string | null;
}

/** `showFromSetupAssistant(instruction:contextText:applicationName:modelId:onSessionStarted:onSessionTerminal:)`. */
export interface SeededAssistantSessionRequest {
  instruction: string;
  contextText: string | null;
  applicationName: string | null;
  modelId?: string | null;
  onSessionStarted?: (sessionId: string) => void;
  onSessionTerminal?: (outcome: AssistantSessionTerminalOutcome) => void;
}

/** `AssistantSessionRehydrateResponse` plus the way the person chose to refine it. */
export interface RehydratedAssistantSession {
  sessionId: string;
  outputText: string;
  userRequest: string | null;
  contextText: string | null;
  input: 'typed' | 'voice';
}

export interface AssistantSessionWindowDeps {
  windowManager: WindowManager;
  modelDeps: AssistantSessionModelDeps;
  getTheme: () => BasilThemePayload;
  hotkeyDisplay: () => string | null;
  blueprintReveal: () => boolean;
  copyOutput: (text: string, rich: boolean) => Promise<void>;
  openExternal: (url: string) => void;
  openHistory: (anchor: Frame | null) => void;
}

interface ActiveSession {
  model: AssistantSessionModel;
  window: BrowserWindow;
  revision: number;
  hasSentInitialSnapshot: boolean;
  lastSignature: string | null;
  snapshotTimer: ReturnType<typeof setTimeout> | null;
  lastAutomaticResizeTarget: Size | null;
  hasResizedWindow: boolean;
  lastStatus: AssistantSessionStatus;
  statusListeners: Array<(status: AssistantSessionStatus) => void>;
  tornDown: boolean;
}

/** Port of `AssistantSessionWindowController` and `AssistantSessionBridgeController`: the one Dill window, its bridge, and the ways it opens. */
export class AssistantSessionWindowController {
  private active: ActiveSession | null = null;

  constructor(private readonly deps: AssistantSessionWindowDeps) {}

  get model(): AssistantSessionModel | null {
    return this.active?.model ?? null;
  }

  get frame(): Frame | null {
    const win = this.active?.window;
    return win && !win.isDestroyed() ? win.getBounds() : null;
  }

  /** `show()`: brings an open widget forward without activating Basil, or opens a fresh one. */
  show(): AssistantSessionModel {
    if (this.active && !this.active.window.isDestroyed()) {
      const win = this.active.window;
      if (win.isMinimized()) win.restore();
      win.showInactive();
      return this.active.model;
    }
    return this.present(new AssistantSessionModel(this.deps.modelDeps));
  }

  /** `showFromSetupAssistant`: replaces any open widget with a typed run against the given context. */
  showSeeded(request: SeededAssistantSessionRequest): void {
    this.closeActive();
    const model = new AssistantSessionModel(this.deps.modelDeps);
    model.detectedApplicationName = request.applicationName ?? 'Setup Assistant';
    model.shouldPersistUI = true;
    const session = this.presentSession(model, null);
    model.publishWidgetSizeForCurrentModality();
    if (request.onSessionStarted || request.onSessionTerminal) {
      let firedStarted = false;
      let firedTerminal = false;
      session.statusListeners.push((status) => {
        if (status === 'running' && !firedStarted) {
          firedStarted = true;
          if (model.sessionId) request.onSessionStarted?.(model.sessionId);
        } else if ((status === 'completed' || status === 'failed') && !firedTerminal) {
          firedTerminal = true;
          const resultText = model.assistantOutput || model.combinedResult;
          request.onSessionTerminal?.({
            sessionId: model.sessionId,
            status,
            resultText: resultText || null,
            errorMessage: model.errorMessage,
          });
        }
      });
    }
    setTimeout(() => {
      if (this.active?.model !== model) return;
      void model.startAssistantSessionFlowFromSetup(request.instruction, request.contextText ?? '', request.modelId ?? null);
    }, SEEDED_START_DELAY_MS);
  }

  /** `show(rehydratedFrom:input:)`: reopens a history entry ready for a typed or spoken refinement. */
  showRehydrated(resume: RehydratedAssistantSession): void {
    this.closeActive();
    const model = new AssistantSessionModel(this.deps.modelDeps);
    model.applyRehydratedState(resume);
    this.presentSession(model, model.currentIdealSize);
    if (resume.input === 'typed') {
      model.enterRefinementMode();
      model.typedRefinementRequestSerial += 1;
      model.changed();
      return;
    }
    setTimeout(() => {
      if (this.active?.model !== model) return;
      model.enterRefinementMode();
      void model.startRefinementRecording();
    }, SEEDED_START_DELAY_MS);
  }

  /** `refreshAppearance`. */
  refreshAppearance(): void {
    const session = this.active;
    if (!session || session.window.isDestroyed()) return;
    this.deps.windowManager.callWindowGlobal(WINDOW_KIND, EVENT_GLOBAL, [{ ...this.deps.getTheme(), type: 'themeChanged' }]);
  }

  /** `reactReady` with the protocol version the page was built for: send `init`, the full snapshot, and load the model list. */
  handlePageReady(windowId: string, body: Record<string, unknown> | undefined): boolean {
    const session = this.sessionFor(windowId);
    if (!session) return false;
    if (Number(body?.protocolVersion) !== PROTOCOL_VERSION) return true;
    this.deps.windowManager.callWindowGlobal(windowId, EVENT_GLOBAL, [{ type: 'init', protocolVersion: PROTOCOL_VERSION, theme: this.deps.getTheme() }]);
    this.emitSnapshot(session, true);
    void session.model.loadModelsIfNeeded();
    return true;
  }

  /** A model picked in the shared popover. */
  selectModel(windowId: string, modelId: string): void {
    this.sessionFor(windowId)?.model.selectModel(modelId);
  }

  /** `AssistantSessionBridgeController.handle(intent:)` plus the web view's `requestResize`. */
  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    const session = this.sessionFor(windowId);
    if (!session) return false;
    const { model } = session;
    const text = typeof body.text === 'string' ? body.text : null;
    switch (body.type) {
      case 'requestResize':
        if (typeof body.width === 'number' && typeof body.height === 'number') this.resizeWindow(session, { width: body.width, height: body.height });
        return true;
      case 'cancelOperation':
        model.cancelOperation();
        return true;
      case 'minimizeWidget':
        if (!session.window.isDestroyed()) session.window.minimize();
        return true;
      case 'setWindowPinned':
        if (typeof body.pinned === 'boolean') this.deps.windowManager.setWindowPinned(windowId, body.pinned);
        return true;
      case 'toggleResultCollapse':
        model.setResultChromeCollapsed(!model.isResultChromeCollapsed);
        return true;
      case 'switchInputMode':
        if (body.mode === 'speak' || body.mode === 'type') void model.switchInputMode(body.mode);
        return true;
      case 'submitTypedInstruction':
        if (text === null) return true;
        model.typedInstruction = text;
        model.assistantSessionStatus = 'running';
        model.typedInputSubmissionRequested = true;
        model.setInputCommitted(true);
        return true;
      case 'stopRecording':
      case 'stopRefinementRecording':
        model.stopRecording();
        return true;
      case 'selectModel':
        if (typeof body.modelId === 'string') model.selectModel(body.modelId);
        return true;
      case 'enterEditMode':
        model.enterEditMode();
        return true;
      case 'cancelEditMode':
        model.cancelEditMode();
        return true;
      case 'applyEdits':
        if (typeof body.content === 'string') model.applyEdits(body.content);
        return true;
      case 'saveAsSample':
        model.saveAsSample(typeof body.content === 'string' ? body.content : null);
        return true;
      case 'enterVoiceRefinement':
        model.enterRefinementMode();
        void model.startRefinementRecording();
        return true;
      case 'enterTypedRefinement':
        if (model.isRefinementMode && (model.isRecording || model.transcriptionStatus === 'running')) model.discardRefinementRecordingForTypedInput();
        else model.enterRefinementMode();
        return true;
      case 'cancelTypedRefinement':
        model.assistantSessionStatus = 'completed';
        if (model.iterationCount === 0) {
          model.isRefinementMode = false;
          model.showRefinementIndicator = false;
        }
        model.changed();
        return true;
      case 'submitTypedRefinement':
        if (text !== null) void model.processRefinementText(text);
        return true;
      case 'copyRichText':
        void this.deps.copyOutput(model.assistantOutput, true);
        return true;
      case 'copyMarkdown':
        void this.deps.copyOutput(model.assistantOutput, false);
        return true;
      case 'openExternalUrl': {
        const url = typeof body.url === 'string' ? body.url : '';
        if (isWebUrl(url)) this.deps.openExternal(url);
        return true;
      }
      case 'openHistory':
        this.deps.openHistory(this.frame);
        return true;
      default:
        return false;
    }
  }

  closeActive(): void {
    const session = this.active;
    if (!session) return;
    this.teardown(session);
    if (!session.window.isDestroyed()) session.window.close();
  }

  private present(model: AssistantSessionModel): AssistantSessionModel {
    this.presentSession(model, null);
    return model;
  }

  /** `presentWindow(with:initialContentSize:)`: 20 points in from the top-right corner of the screen in use. */
  private presentSession(model: AssistantSessionModel, initialSize: Size | null): ActiveSession {
    const record = this.deps.windowManager.openOrFocus(WINDOW_KIND);
    const win = record.browserWindow;
    const size = initialSize ?? DEFAULT_WIDGET_SIZE;
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    win.setBounds(topRightFrame(size, display.workArea), false);
    const session: ActiveSession = {
      model,
      window: win,
      revision: 0,
      hasSentInitialSnapshot: false,
      lastSignature: null,
      snapshotTimer: null,
      lastAutomaticResizeTarget: null,
      hasResizedWindow: false,
      lastStatus: model.assistantSessionStatus,
      statusListeners: [],
      tornDown: false,
    };
    this.active = session;
    model.onChange = () => {
      this.scheduleSnapshot(session);
      if (model.assistantSessionStatus !== session.lastStatus) {
        session.lastStatus = model.assistantSessionStatus;
        for (const listener of session.statusListeners) listener(session.lastStatus);
      }
    };
    model.onMeter = (level) => {
      if (!session.tornDown) this.deps.windowManager.callWindowGlobal(WINDOW_KIND, EVENT_GLOBAL, [{ type: 'meter', audioLevel: level }]);
    };
    model.onSizeRequest = (requested) => this.resizeWindow(session, requested);
    model.onCloseRequest = () => {
      if (this.active === session) this.closeActive();
    };
    win.on('closed', () => this.teardown(session));
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.meta || input.control || input.alt) return;
      const key = input.key.toLowerCase();
      if (key === 'w') {
        event.preventDefault();
        win.close();
      } else if (key === 'm') {
        event.preventDefault();
        win.minimize();
      }
    });
    return session;
  }

  /** `windowWillClose`: a recording in progress is dropped; the backend session is left for history. */
  private teardown(session: ActiveSession): void {
    if (session.tornDown) return;
    session.tornDown = true;
    if (session.snapshotTimer) clearTimeout(session.snapshotTimer);
    session.model.errorMessage = null;
    session.model.dispose();
    if (this.active === session) this.active = null;
  }

  private sessionFor(windowId: string): ActiveSession | null {
    const session = this.active;
    return session && windowId === WINDOW_KIND && !session.tornDown ? session : null;
  }

  /** `resizeWindow(to:)`, with the first resize unanimated while the blueprint reveal plays. */
  private resizeWindow(session: ActiveSession, requested: Size): void {
    const win = session.window;
    if (win.isDestroyed() || session.tornDown) return;
    const current = win.getBounds();
    const workArea = screen.getDisplayMatching(current).workArea;
    const target = clampedResizeTarget(requested, workArea);
    if (sameSize(session.lastAutomaticResizeTarget, target)) return;
    session.lastAutomaticResizeTarget = target;
    const frame = anchoredResizeFrame(current, requested, workArea);
    if (!frame) return;
    const animate = session.hasResizedWindow || !this.deps.blueprintReveal();
    session.hasResizedWindow = true;
    win.setBounds(frame, animate && process.platform === 'darwin');
  }

  private scheduleSnapshot(session: ActiveSession): void {
    if (session.tornDown || session.snapshotTimer) return;
    session.snapshotTimer = setTimeout(() => {
      session.snapshotTimer = null;
      this.emitSnapshot(session, false);
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  /** `emitSnapshot(forceSnapshot:)`: the first payload is a snapshot, later ones deltas, and an unchanged payload is not sent. */
  private emitSnapshot(session: ActiveSession, force: boolean): void {
    if (session.tornDown) return;
    const payload = this.buildSnapshot(session.model);
    const signature = snapshotSignature(payload);
    if (!force && signature === session.lastSignature) return;
    session.lastSignature = signature;
    session.revision += 1;
    const type = force || !session.hasSentInitialSnapshot ? 'snapshot' : 'delta';
    session.hasSentInitialSnapshot = true;
    this.deps.windowManager.callWindowGlobal(WINDOW_KIND, EVENT_GLOBAL, [{ ...payload, type, revision: session.revision, protocolVersion: PROTOCOL_VERSION }]);
  }

  /** `buildSnapshotPayload`. */
  private buildSnapshot(model: AssistantSessionModel): Record<string, unknown> {
    const isProcessing = model.ocrStatus === 'running' || model.transcriptionStatus === 'running' || model.assistantSessionStatus === 'running';
    const theme = this.deps.getTheme();
    const colors = model.isRecording
      ? { base: theme.recordingBase, accent: theme.recordingAccent }
      : isProcessing
        ? { base: theme.processingBase, accent: theme.processingAccent }
        : { base: theme.readyBase, accent: theme.readyAccent };
    const info = (models: ModelInfo[]): ModelInfo[] => models.map((entry) => ({ id: entry.id, displayName: entry.displayName, isApiModel: entry.isApiModel }));
    return {
      ocrStatus: model.ocrStatus,
      transcriptionStatus: model.transcriptionStatus,
      assistantSessionStatus: model.assistantSessionStatus,
      errorMessage: model.errorMessage,
      assistantOutput: model.assistantOutput,
      thinkingContent: model.thinkingContent,
      isRecording: model.isRecording,
      audioLevel: model.audioLevel,
      elapsedSeconds: model.elapsedSeconds,
      transcriptionText: model.transcriptionText,
      transcriptionProgressMessage: model.transcriptionProgressMessage,
      transcriptionProgressFraction: model.transcriptionProgressFraction,
      shouldPersistUI: model.shouldPersistUI,
      isResultChromeCollapsed: model.isResultChromeCollapsed,
      hasTextSelection: model.hasTextSelection,
      selectedText: model.selectionContext?.selectedText ?? null,
      detectedApplicationName: model.detectedApplicationName ?? model.selectionContext?.applicationName ?? null,
      pasteOutcome: model.pasteOutcome,
      pasteTargetApplicationName: model.pasteTargetApplicationName,
      isRefinementMode: model.isRefinementMode,
      iterationCount: model.iterationCount,
      showRefinementIndicator: model.showRefinementIndicator,
      typedRefinementRequestSerial: model.typedRefinementRequestSerial,
      inputMode: model.inputMode,
      inputCommitted: model.inputCommitted,
      typedInstruction: model.typedInstruction,
      ocrText: model.ocrText,
      canSubmitTypedInstruction: Boolean(model.ocrText),
      selectedModelId: model.selectedModelId,
      availableModels: info(model.availableModels),
      localModels: info(model.localModels),
      apiModels: info(model.apiModels),
      useApiModels: model.useApiModels,
      isLoadingModels: model.isLoadingModels,
      sampleSaved: model.sampleSaved,
      savingSample: model.savingSample,
      isEditMode: model.isEditMode,
      editableContentSeed: model.isEditMode ? model.editableContent : model.assistantOutput,
      hotkeyDisplayString: this.deps.hotkeyDisplay(),
      bubbleMode: bubbleMode(model.isRecording, isProcessing),
      bubbleColors: colors,
    };
  }
}
