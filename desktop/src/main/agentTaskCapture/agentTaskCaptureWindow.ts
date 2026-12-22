import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { dialog, type BrowserWindow } from 'electron';
import { openLocalFile } from '../bridge/openPolicy';
import type { BasilFontPayload, BasilThemePayload } from '../appearance/themeCoordinator';
import type { WindowManager } from '../windows/windowManager';
import type { NewAgentRequest } from '../agentTaskResult/agentTaskHost';
import { AgentTaskCaptureModel, type AgentTaskCaptureModelDeps, type CaptureModality } from './agentTaskCaptureModel';
import type { PlacementFrame } from './resultWindowPlacement';

const CAPTURE_WINDOW_ID = 'agentTaskCapture';
const SNAPSHOT_THROTTLE_MS = 50;
const HANDOFF_DELAY_MS = 100;
const ACKNOWLEDGMENT_TIMEOUT_MS = 5_000;
/** `defaultHeaderExtent`, `collapsedBottomInset`, and `collapsedWidth`. */
const DEFAULT_HEADER_EXTENT = 36;
const COLLAPSED_BOTTOM_INSET = 8;
const COLLAPSED_WIDTH = 200;

export interface AgentTaskCaptureWindowDeps {
  windowManager: WindowManager;
  /** Builds the model dependencies with a fresh microphone for each capture, as each view model owns its own `AudioCaptureService`. */
  modelDeps: () => AgentTaskCaptureModelDeps;
  defaultModality: () => Promise<CaptureModality>;
  installNewAgent: (request: NewAgentRequest) => void;
  showStandaloneHistory: (anchorFrame?: PlacementFrame) => void;
  sendSocketMessage: (message: Record<string, unknown>) => void;
  writePastedImages: (dataUrls: string[]) => string[];
  hotkeyDisplay: () => string | null;
  getTheme: () => BasilThemePayload;
  getFonts: () => BasilFontPayload;
  getTextScale: () => number;
  getPort: () => number;
  beep: () => void;
}

/** `AgentTaskCaptureAcknowledgmentGate`: true exactly once per `begin`, and only before the deadline. */
export class AcknowledgmentGate {
  private deadline: number | null = null;

  begin(now = Date.now()): void {
    this.deadline = now + ACKNOWLEDGMENT_TIMEOUT_MS;
  }

  consume(now = Date.now()): boolean {
    const deadline = this.deadline;
    this.deadline = null;
    return deadline !== null && now <= deadline;
  }
}

interface ActiveCapture {
  model: AgentTaskCaptureModel;
  window: BrowserWindow;
  snapshotRevision: number;
  audioRevision: number;
  isDraggingOver: boolean;
  headerExtent: number;
  userExpandedSize: { width: number; height: number } | null;
  userExpandedSizeBeforeCollapse: { width: number; height: number } | null;
  hasPendingResizeWhileCollapsed: boolean;
  lastFrame: PlacementFrame;
  didNotifyBackendWidgetClosed: boolean;
  snapshotTimer: ReturnType<typeof setTimeout> | null;
  lastSnapshotAt: number;
  levelTimer: ReturnType<typeof setTimeout> | null;
  lastLevelAt: number;
  pickerOpen: boolean;
  tornDown: boolean;
}

/**
 * Port of `AgentTaskCaptureInputWindowController`: one Paprika capture window at a time, its view model, the page bridge, and the handoff to the result window.
 */
export class AgentTaskCaptureWindow {
  private active: ActiveCapture | null = null;
  private opening = false;
  readonly acknowledgmentGate = new AcknowledgmentGate();

  constructor(private readonly deps: AgentTaskCaptureWindowDeps) {}

  get isVisible(): boolean {
    return this.active !== null;
  }

  /** `anyCaptureViewModel`: the model only while it is capturing. */
  get capturingModel(): AgentTaskCaptureModel | null {
    return this.active?.model.isCapturing ? this.active.model : null;
  }

  get model(): AgentTaskCaptureModel | null {
    return this.active?.model ?? null;
  }

  get frame(): PlacementFrame | null {
    const win = this.active?.window;
    return win && !win.isDestroyed() ? win.getBounds() : null;
  }

  /** `showAgentTaskCaptureWidget(preGeneratedAgentTaskId:awaitingBackendAcknowledgment:)`. Does nothing while a capture window is open, and only a window this call opens is armed. */
  async show(preGeneratedAgentTaskId?: string | null, awaitingBackendAcknowledgment = false): Promise<void> {
    if (this.active || this.opening) return;
    this.opening = true;
    let modality: CaptureModality = 'voice';
    try {
      modality = await this.deps.defaultModality();
    } catch {
      modality = 'voice';
    }
    try {
      if (this.active) return;
      const model = new AgentTaskCaptureModel(this.deps.modelDeps(), {
        preGeneratedAgentTaskId: preGeneratedAgentTaskId || randomUUID().toUpperCase(),
        initialModality: modality,
      });
      const record = this.deps.windowManager.openOrFocus(CAPTURE_WINDOW_ID, { modality });
      const win = record.browserWindow;
      const capture: ActiveCapture = {
        model,
        window: win,
        snapshotRevision: 0,
        audioRevision: 0,
        isDraggingOver: false,
        headerExtent: DEFAULT_HEADER_EXTENT,
        userExpandedSize: null,
        userExpandedSizeBeforeCollapse: null,
        hasPendingResizeWhileCollapsed: false,
        lastFrame: win.getBounds(),
        didNotifyBackendWidgetClosed: false,
        snapshotTimer: null,
        lastSnapshotAt: 0,
        levelTimer: null,
        lastLevelAt: 0,
        pickerOpen: false,
        tornDown: false,
      };
      this.active = capture;
      this.wireModel(capture);
      this.wireWindow(capture);
      model.startCapture();
      if (awaitingBackendAcknowledgment) this.acknowledgmentGate.begin();
    } finally {
      this.opening = false;
    }
  }

  /** `hide()`: cancels a running capture, then closes. */
  hide(): void {
    this.active?.model.cancelCapture();
    this.hideWithoutCanceling();
  }

  /** `cancelActiveCapture()`. */
  cancelActiveCapture(): void {
    this.active?.model.cancelCapture();
  }

  /** `consumeBackendAcknowledgment`: only the open window's gate counts. */
  consumeBackendAcknowledgment(): boolean {
    return this.active ? this.acknowledgmentGate.consume() : false;
  }

  /** `dismissAfterBackendRejection`: closes quietly, without `agent_task_widget_closed` or `stop-agent-task-capture`. */
  dismissAfterBackendRejection(): void {
    if (!this.acknowledgmentGate.consume()) return;
    const capture = this.active;
    if (!capture) return;
    capture.didNotifyBackendWidgetClosed = true;
    capture.model.cancelCaptureWithoutBackendNotification();
  }

  /** The page asked for its init payload. */
  handlePageReady(windowId: string): boolean {
    const capture = this.captureFor(windowId);
    if (!capture) return false;
    capture.snapshotRevision += 1;
    this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTaskCapture.onInit', [
      {
        port: this.deps.getPort(),
        agentTaskDisplayName: 'Paprika',
        theme: this.deps.getTheme(),
        fonts: this.deps.getFonts(),
        snapshot: this.snapshot(capture),
      },
    ]);
    return true;
  }

  /** `refreshAppearance`: a new text size changes the size the window needs. */
  refreshAppearance(): void {
    this.active?.model.requestPanelResize();
  }

  setSelectedModel(windowId: string, modelId: string | null): void {
    const capture = this.captureFor(windowId);
    if (!capture) return;
    capture.model.selectedAgentTaskModelId = modelId;
    this.scheduleSnapshot(capture);
  }

  /** Files dropped on the window, from the native drop handler. */
  addReferencePaths(windowId: string, paths: string[]): boolean {
    const capture = this.captureFor(windowId);
    if (!capture) return false;
    capture.model.addReferencePaths(paths);
    return true;
  }

  handleBackendEvent(eventType: string, json: Record<string, unknown>): void {
    this.active?.model.handleBackendEvent(eventType, json);
  }

  /** `handle(_:viewModel:)`. Returns false for windows that are not the capture window. */
  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    const capture = this.captureFor(windowId);
    if (!capture) return false;
    const { model } = capture;
    const type = typeof body.type === 'string' ? body.type : '';
    switch (type) {
      case 'captureInputReady':
        return this.handlePageReady(windowId);
      case 'requestSnapshot':
        this.pushSnapshot(capture);
        return true;
      case 'requestCaptureResize':
        if (typeof body.width === 'number' && typeof body.height === 'number') this.resizeWindow(capture, { width: body.width, height: body.height });
        return true;
      case 'captureHeaderExtent':
        if (typeof body.height === 'number' && Number.isFinite(body.height) && body.height > 0) capture.headerExtent = body.height;
        return true;
      case 'toggleWindowCollapse':
        this.applyWindowCollapse(capture, body.collapsed === true);
        return true;
      case 'enterVoiceMode':
        model.enterVoiceMode();
        return true;
      case 'enterTextEntryMode':
        model.enterTextEntryMode();
        return true;
      case 'updateTextDraft':
        if (typeof body.text === 'string') model.setTextPrompt(body.text);
        return true;
      case 'submitTextPrompt': {
        const text = typeof body.text === 'string' ? body.text : '';
        const modelId = typeof body.modelId === 'string' && body.modelId ? body.modelId : null;
        if (!text.trim() || model.isSubmittingTextPrompt || model.hasCompleted) return true;
        model.setTextPrompt(text);
        model.selectedAgentTaskModelId = modelId;
        void model.submitTextPrompt(modelId);
        return true;
      }
      case 'setSelectedModel':
        model.selectedAgentTaskModelId = typeof body.modelId === 'string' && body.modelId ? body.modelId : null;
        this.scheduleSnapshot(capture);
        return true;
      case 'cancelCapture':
        this.hide();
        return true;
      case 'pickReferenceFiles':
        void this.presentReferenceFilePicker(capture);
        return true;
      case 'removeReferencePath':
        if (typeof body.index === 'number') model.removeReferencePath(body.index);
        return true;
      case 'openReferencePath':
        if (typeof body.path === 'string' && model.referencePaths.includes(body.path)) void openLocalFile(body.path);
        return true;
      case 'filesDropped':
        if (Array.isArray(body.paths)) model.addReferencePaths(body.paths.filter((p): p is string => typeof p === 'string'));
        return true;
      case 'savePastedImages':
        this.savePastedImages(capture, Array.isArray(body.dataUrls) ? body.dataUrls.filter((u): u is string => typeof u === 'string') : []);
        return true;
      case 'setDraggingOver':
        capture.isDraggingOver = body.isDraggingOver === true || body.value === true;
        this.pushSnapshot(capture);
        return true;
      case 'showHistory':
        this.deps.showStandaloneHistory(this.frame ?? undefined);
        return true;
      default:
        return false;
    }
  }

  private captureFor(windowId: string): ActiveCapture | null {
    return windowId === CAPTURE_WINDOW_ID && this.active && !this.active.tornDown ? this.active : null;
  }

  private wireModel(capture: ActiveCapture): void {
    const { model } = capture;
    model.onChange = () => this.scheduleSnapshot(capture);
    model.onAudioLevel = (level) => this.scheduleAudioLevel(capture, level);
    model.onSizeRequest = (size) => this.resizeWindow(capture, size);
    model.onCaptureComplete = () => {
      setTimeout(() => {
        if (this.active === capture) this.handoffToResultWidget(capture);
      }, HANDOFF_DELAY_MS);
    };
    model.onCaptureCanceled = () => {
      if (this.active === capture) this.hideWithoutCanceling();
    };
  }

  private wireWindow(capture: ActiveCapture): void {
    const win = capture.window;
    // Only a drag on the window edge raises `will-resize`, so it is the person's chosen size and never one of ours.
    win.on('will-resize', (_event, newBounds) => {
      if (this.deps.windowManager.isCollapsed(CAPTURE_WINDOW_ID)) return;
      capture.userExpandedSize = { width: newBounds.width, height: newBounds.height };
    });
    win.on('resized', () => {
      if (!win.isDestroyed()) capture.lastFrame = win.getBounds();
    });
    win.on('moved', () => {
      if (!win.isDestroyed()) capture.lastFrame = win.getBounds();
    });
    // Cmd+W and the close button route through `hide()`, as `windowShouldClose` does.
    win.on('close', () => {
      if (capture.tornDown) return;
      const { model } = capture;
      this.teardown(capture);
      model.cancelCapture();
    });
    win.on('closed', () => {
      if (!capture.tornDown) this.teardown(capture);
    });
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.meta || input.control || input.alt) return;
      const key = input.key.toLowerCase();
      if (key === 'w') {
        event.preventDefault();
        this.hide();
      } else if (key === 'm') {
        event.preventDefault();
        win.minimize();
      }
    });
  }

  /** `handoffToResultWidget()`. */
  private handoffToResultWidget(capture: ActiveCapture): void {
    const { model } = capture;
    const agentTaskId = model.preGeneratedAgentTaskId ?? randomUUID().toUpperCase();
    const initialAgentTask = model.isTextEntryMode ? model.textPrompt.trim() : null;
    const captureFrame = this.frame ?? capture.lastFrame;
    this.deps.installNewAgent({
      agentTaskId,
      initialAgentTask,
      placement: { kind: 'topRightScreenContainingFrame', frame: captureFrame },
      initialReferencePaths: [...model.referencePaths],
    });
    this.hideWithoutCanceling();
  }

  private hideWithoutCanceling(): void {
    const capture = this.active;
    if (!capture) return;
    this.teardown(capture);
    if (!capture.window.isDestroyed()) capture.window.close();
  }

  private teardown(capture: ActiveCapture): void {
    if (capture.tornDown) return;
    capture.tornDown = true;
    this.notifyBackendWidgetClosedIfNeeded(capture);
    if (capture.snapshotTimer) clearTimeout(capture.snapshotTimer);
    if (capture.levelTimer) clearTimeout(capture.levelTimer);
    capture.model.dispose();
    if (this.active === capture) this.active = null;
  }

  private notifyBackendWidgetClosedIfNeeded(capture: ActiveCapture): void {
    if (capture.didNotifyBackendWidgetClosed) return;
    capture.didNotifyBackendWidgetClosed = true;
    const agentTaskId = capture.model.preGeneratedAgentTaskId;
    this.deps.sendSocketMessage({
      type: 'agent_task_widget_closed',
      is_awaiting_user_input: false,
      timestamp: Date.now() / 1000,
      ...(agentTaskId ? { agent_task_id: agentTaskId } : {}),
    });
  }

  /** `resizeWindow(to:)`: a collapsed window stays a header strip and reconciles on expand. */
  private resizeWindow(capture: ActiveCapture, size: { width: number; height: number }): void {
    const wm = this.deps.windowManager;
    if (wm.isCollapsed(CAPTURE_WINDOW_ID)) {
      capture.window.setResizable(capture.model.isTextEntryMode);
      capture.hasPendingResizeWhileCollapsed = true;
      return;
    }
    wm.resizeCaptureWindow(CAPTURE_WINDOW_ID, size, capture.model.isTextEntryMode, capture.userExpandedSize);
    if (!capture.window.isDestroyed()) capture.lastFrame = capture.window.getBounds();
  }

  /** `applyWindowCollapse`: only text entry collapses, to a strip as tall as the page's header. */
  private applyWindowCollapse(capture: ActiveCapture, collapsed: boolean): void {
    const wm = this.deps.windowManager;
    if (wm.isCollapsed(CAPTURE_WINDOW_ID) === collapsed) return;
    if (collapsed) {
      if (!capture.model.isTextEntryMode) return;
      capture.userExpandedSizeBeforeCollapse = capture.userExpandedSize;
      const scale = Math.max(1, this.deps.getTextScale());
      wm.setCollapsed(CAPTURE_WINDOW_ID, true, {
        width: Math.round(COLLAPSED_WIDTH * scale),
        height: Math.max(capture.headerExtent, 1) + COLLAPSED_BOTTOM_INSET,
      });
      return;
    }
    wm.setCollapsed(CAPTURE_WINDOW_ID, false);
    capture.userExpandedSize = capture.userExpandedSizeBeforeCollapse;
    capture.userExpandedSizeBeforeCollapse = null;
    if (capture.hasPendingResizeWhileCollapsed) {
      capture.hasPendingResizeWhileCollapsed = false;
      capture.model.requestPanelResize();
    }
  }

  private async presentReferenceFilePicker(capture: ActiveCapture): Promise<void> {
    if (capture.pickerOpen) return;
    capture.pickerOpen = true;
    try {
      const result = await dialog.showOpenDialog(capture.window, {
        title: 'Attach Files or Folders',
        properties: ['openFile', 'openDirectory', 'multiSelections'],
      });
      if (!result.canceled && result.filePaths.length > 0 && this.active === capture) capture.model.addReferencePaths(result.filePaths);
    } finally {
      capture.pickerOpen = false;
    }
  }

  /** `savePastedImages`: the window has no error line, so a failure beeps. */
  private savePastedImages(capture: ActiveCapture, dataUrls: string[]): void {
    try {
      const paths = this.deps.writePastedImages(dataUrls);
      capture.model.addReferencePaths(paths);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn(`[AgentTaskCaptureInput] Could not save pasted images: ${error instanceof Error ? error.message : String(error)}`);
      this.deps.beep();
    }
  }

  private snapshot(capture: ActiveCapture): Record<string, unknown> {
    const state = capture.model.state;
    return {
      ...state,
      revision: capture.snapshotRevision,
      agentTaskHotkeyDisplay: this.deps.hotkeyDisplay(),
      referencePaths: state.referencePaths.map((path) => ({ path, isDirectory: isDirectory(path) })),
      isDraggingOver: capture.isDraggingOver,
    };
  }

  private pushSnapshot(capture: ActiveCapture): void {
    if (capture.tornDown || capture.window.isDestroyed()) return;
    capture.snapshotRevision += 1;
    capture.lastSnapshotAt = Date.now();
    this.deps.windowManager.callWindowGlobal(CAPTURE_WINDOW_ID, 'window.basilAgentTaskCapture.onSnapshot', [this.snapshot(capture)]);
  }

  /** `objectWillChange.throttle(50 ms, latest: true)`. */
  private scheduleSnapshot(capture: ActiveCapture): void {
    if (capture.snapshotTimer) return;
    const wait = Math.max(0, capture.lastSnapshotAt + SNAPSHOT_THROTTLE_MS - Date.now());
    capture.snapshotTimer = setTimeout(() => {
      capture.snapshotTimer = null;
      this.pushSnapshot(capture);
    }, wait);
  }

  /** `$audioLevel.throttle(50 ms, latest: true)` on its own channel. */
  private scheduleAudioLevel(capture: ActiveCapture, _level: number): void {
    if (capture.levelTimer) return;
    const wait = Math.max(0, capture.lastLevelAt + SNAPSHOT_THROTTLE_MS - Date.now());
    capture.levelTimer = setTimeout(() => {
      capture.levelTimer = null;
      if (capture.tornDown || capture.window.isDestroyed()) return;
      capture.lastLevelAt = Date.now();
      capture.audioRevision += 1;
      this.deps.windowManager.callWindowGlobal(CAPTURE_WINDOW_ID, 'window.basilAgentTaskCapture.onAudioLevel', [capture.model.audioLevel, capture.audioRevision]);
    }, wait);
  }
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}
