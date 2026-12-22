import { screen, type BrowserWindow } from 'electron';
import type { BackendHotkeyBinding } from '../hotkeys/hotkeySync';
import type { MicrophoneCapture } from '../nativeHelper/microphoneCapture';
import type { BasilThemePayload } from '../appearance/themeCoordinator';
import { TranscriptionHotkeyGesture, type TranscriptionHotkeyControllerState } from './transcriptionHotkeyGesture';
import { loadTranscriptionModels, swapTranscriptionModel, type TranscriptionModelApi, type TranscriptionModelOption } from './transcriptionModels';
import { TranscriptionSession, type TranscriptionSocket } from './transcriptionSession';
import { clipboardTextForTranscription, hotkeyDisplayString, parseTextReplacementRules, type TranscriptionTextReplacementRule } from './transcriptionText';
import {
  FALLBACK_EXPANDED_WIDGET_SIZE,
  initialWidgetFrame,
  MINIMIZED_WIDGET_SIZE,
  parseTranscriptionGeometry,
  savedPositionFor,
  type FrameRect,
  type FrameSize,
  type TranscriptionWidgetGeometry,
} from './transcriptionWidgetFrame';
import type { WindowManager } from '../windows/windowManager';

export interface TranscriptionWidgetHostDeps extends TranscriptionModelApi {
  patchTranscriptionSettings: (body: Record<string, unknown>) => Promise<unknown>;
  windowManager: WindowManager;
  socket: TranscriptionSocket;
  capture: MicrophoneCapture;
  frontmostApp: () => Promise<{ appName: string; windowTitle: string }>;
  getTheme: () => BasilThemePayload;
  getHotkeyBinding: () => BackendHotkeyBinding | null;
  showModelMenu: (windowId: string, anchor: FrameRect, models: TranscriptionModelOption[], selectedModelId: string, onSelect: (modelId: string) => void) => void;
  showErrorPopover: (windowId: string, anchor: FrameRect, message: string) => void;
  writeClipboard: (text: string) => void;
  openMicrophoneSettings: () => void;
  onRecordingChanged: (isRecording: boolean) => void;
}

interface CachedTranscriptionSettings {
  autoPaste: boolean;
  autoCloseOnPaste: boolean;
  modelUnloadDelay: number;
  enablePushToTalk: boolean;
  pushToTalkThresholdMs: number;
  textReplacements: TranscriptionTextReplacementRule[];
  geometry: TranscriptionWidgetGeometry;
}

const WINDOW_KIND = 'transcriptionWidget';
const GLOBAL = 'window.basilTranscriptionWidget.onEvent';
const PROTOCOL_VERSION = 1;

/** Port of `TranscriptionWindowController` and `TranscriptionBridgeController`. */
export class TranscriptionWidgetHost {
  private session: TranscriptionSession | null = null;
  private windowId: string | null = null;
  private window: BrowserWindow | null = null;
  private showing: Promise<void> | null = null;
  private initialization: Promise<void> | null = null;
  private isMinimized = false;
  private savedFullSize: FrameSize | null = null;
  private fullMinimumSize: FrameSize = { width: 426, height: 200 };
  private models: TranscriptionModelOption[] = [];
  private currentModelId = '';
  private isSwapping = false;
  private settings: CachedTranscriptionSettings = {
    autoPaste: false,
    autoCloseOnPaste: false,
    modelUnloadDelay: 300,
    enablePushToTalk: false,
    pushToTalkThresholdMs: 500,
    textReplacements: [],
    geometry: { widgetSize: null, widgetPosition: null, isMinimized: false },
  };
  private revision = 0;
  private lastSignature: string | null = null;
  private pageReady = false;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private moveTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private hotkeySuppressed = false;
  private readonly gesture = new TranscriptionHotkeyGesture();

  constructor(private readonly deps: TranscriptionWidgetHostDeps) {}

  get isVisible(): boolean {
    return this.window !== null && !this.window.isDestroyed();
  }

  get isRecording(): boolean {
    return this.session?.isRecording ?? false;
  }

  get hotkeyState(): TranscriptionHotkeyControllerState {
    const session = this.session;
    if (!session) return 'idle';
    if (session.isStartingRecording) return 'starting';
    if (session.isRecording) return 'recording';
    if (session.isProcessing) return 'processing';
    return session.lifecycle === 'failed' ? 'failed' : 'idle';
  }

  /** The tray item and app menu: show the widget, or close it when it is open. */
  toggle(): void {
    if (this.isVisible) this.hide();
    else void this.show(false);
  }

  show(autoStartRecording: boolean): Promise<void> {
    if (this.isVisible) return Promise.resolve();
    if (!this.showing) {
      this.showing = this.createWidget(autoStartRecording).finally(() => {
        this.showing = null;
      });
    }
    return this.showing;
  }

  hide(): void {
    if (!this.isVisible || !this.windowId) return;
    this.scheduleModelUnload();
    this.teardown(true);
  }

  private scheduleModelUnload(): void {
    const delaySeconds = this.settings.modelUnloadDelay;
    if (delaySeconds >= 0 && this.deps.socket.isConnected) {
      this.deps.socket.send({ agent_task_action: 'schedule_model_unload', delay_seconds: delaySeconds });
    }
  }

  async startRecording(): Promise<void> {
    if (!this.isVisible) {
      await this.show(true);
      await this.initialization;
      return;
    }
    this.window?.showInactive();
    const session = this.session;
    if (!session) return;
    if (session.isStartingRecording) {
      session.cancelRecordingStartup();
      return;
    }
    if (session.isConnected) await session.startRecording();
    else await session.initialize(true);
  }

  stopRecording(): void {
    this.session?.stopRecording();
  }

  async cancelRecording(): Promise<void> {
    const session = this.session;
    if (!session || !(session.isRecording || session.isStartingRecording)) return;
    await session.cancelRecording();
  }

  /** `transcribe_audio` from the native hotkey monitor. */
  handleHotkey(phase: 'press' | 'release', holdDurationMs: number): void {
    const binding = this.deps.getHotkeyBinding();
    const isDoublePress = binding?.is_double_press === true;
    if (phase === 'press') {
      if (this.hotkeySuppressed) {
        this.gesture.reset();
        return;
      }
      if (isDoublePress) this.handleDoublePress();
      else void this.handleChordPress();
      return;
    }
    const { enablePushToTalk, pushToTalkThresholdMs } = this.settings;
    if (isDoublePress) {
      const action = this.gesture.release(holdDurationMs, pushToTalkThresholdMs, enablePushToTalk, this.hotkeyState);
      if (action.kind === 'stopRecording') this.stopRecording();
      return;
    }
    if (!enablePushToTalk || holdDurationMs < pushToTalkThresholdMs) return;
    if (this.session?.isStartingRecording) void this.cancelRecording();
    else if (this.isRecording) this.stopRecording();
  }

  /** `cancel_recording` (Escape), registered only while a recording runs. */
  handleCancelHotkey(): void {
    if (this.isVisible && this.isRecording) void this.cancelRecording();
  }

  /** `{event, data}` transcription broadcasts from the backend. */
  handleBackendEvent(event: string, json: Record<string, unknown>): void {
    this.session?.handleEvent(event, json);
  }

  handlePageReady(windowId: string): void {
    if (windowId !== this.windowId) return;
    this.pageReady = true;
    this.deps.windowManager.callWindowGlobal(windowId, GLOBAL, [{ type: 'init', protocolVersion: PROTOCOL_VERSION, theme: this.deps.getTheme() }]);
    this.emitSnapshot(true);
  }

  themeChanged(): void {
    if (this.windowId && this.pageReady) {
      this.deps.windowManager.callWindowGlobal(this.windowId, GLOBAL, [{ ...this.deps.getTheme(), type: 'themeChanged' }]);
      this.emitSnapshot(false);
    }
  }

  handleIntent(windowId: string, body: Record<string, unknown>): void {
    if (windowId !== this.windowId) return;
    const session = this.session;
    switch (body.type) {
      case 'toggleRecording':
        void session?.toggleRecording();
        return;
      case 'cancelRecording':
        void session?.cancelRecording();
        return;
      case 'toggleMinimizedState':
        this.toggleMinimized();
        return;
      case 'minimizeWindow':
        if (!this.isMinimized) this.window?.minimize();
        return;
      case 'close':
        void (async () => {
          if (session && (session.isRecording || session.isStartingRecording)) await session.cancelRecording();
          this.toggle();
        })();
        return;
      case 'clearTranscription':
        session?.clearTranscription();
        return;
      case 'copyToClipboard':
        if (session) this.deps.writeClipboard(clipboardTextForTranscription(session.transcriptionText, this.settings.textReplacements));
        return;
      case 'selectTranscriptionModel':
        if (typeof body.modelId === 'string') void this.swapModel(body.modelId);
        return;
      case 'showTranscriptionModelMenu': {
        const anchor = this.pageAnchor(body.anchorRect);
        if (!anchor) return;
        this.deps.showModelMenu(windowId, anchor, this.models, this.currentModelId, (modelId) => void this.swapModel(modelId));
        return;
      }
      case 'openSystemMicrophoneSettings':
        this.deps.openMicrophoneSettings();
        return;
      case 'showErrorPopover': {
        const error = session?.error;
        const content = this.window?.getContentBounds();
        if (!error || !content) return;
        const size = Math.min(20, content.width, content.height);
        this.deps.showErrorPopover(windowId, { x: content.x + content.width - size, y: content.y + content.height - size, width: size, height: size }, error);
        return;
      }
      default:
        return;
    }
  }

  private async createWidget(autoStartRecording: boolean): Promise<void> {
    if (this.deps.socket.isConnected) this.deps.socket.send({ agent_task_action: 'cancel_model_unload' });
    await this.refreshSettings();
    const session = new TranscriptionSession({
      socket: this.deps.socket,
      capture: this.deps.capture,
      frontmostApp: this.deps.frontmostApp,
      cachedSettings: () => this.settings,
      refreshSettings: async () => {
        await this.refreshSettings();
        return this.settings;
      },
      requestClose: () => this.hide(),
      setHotkeySuppressed: (suppressed) => {
        this.hotkeySuppressed = suppressed;
        this.gesture.reset();
      },
      onRecordingChanged: (isRecording) => this.deps.onRecordingChanged(isRecording),
      onChange: () => this.scheduleSnapshot(),
      onAudioLevel: (audioLevel) => {
        if (this.windowId && this.pageReady) this.deps.windowManager.callWindowGlobal(this.windowId, GLOBAL, [{ type: 'meter', audioLevel }]);
      },
    });
    session.pendingAutoStartRecording = autoStartRecording;
    this.session = session;
    this.isMinimized = this.settings.geometry.isMinimized;
    this.revision = 0;
    this.lastSignature = null;
    this.pageReady = false;

    const record = this.deps.windowManager.openOrFocus(WINDOW_KIND);
    const win = record.browserWindow;
    this.windowId = record.windowId;
    this.window = win;
    const [minWidth, minHeight] = win.getMinimumSize();
    this.fullMinimumSize = { width: minWidth, height: minHeight };
    const displays = screen.getAllDisplays().map((display) => ({ id: display.id, workArea: display.workArea }));
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const frame = initialWidgetFrame(
      this.settings.geometry,
      { width: minWidth, height: minHeight },
      displays,
      { id: cursorDisplay.id, workArea: cursorDisplay.workArea },
      screen.getPrimaryDisplay().bounds.height,
    );
    this.savedFullSize = frame.savedFullSize;
    if (this.isMinimized) this.deps.windowManager.setCollapsed(record.windowId, true, MINIMIZED_WIDGET_SIZE, { animated: false });
    win.setBounds(frame.bounds, false);
    win.setMinimizable(!this.isMinimized);
    win.on('move', () => this.debounceSave('move'));
    win.on('resize', () => this.debounceSave('resize'));
    win.once('closed', () => {
      if (this.window !== win) return;
      this.scheduleModelUnload();
      this.teardown(false);
    });

    void this.loadModels();
    this.initialization = session.initialize(autoStartRecording).finally(() => {
      this.initialization = null;
    });
  }

  private teardown(closeWindow: boolean): void {
    const win = this.window;
    this.session?.dispose();
    this.session = null;
    this.window = null;
    this.windowId = null;
    this.pageReady = false;
    this.hotkeySuppressed = false;
    this.gesture.reset();
    for (const timer of [this.snapshotTimer, this.moveTimer, this.resizeTimer]) if (timer) clearTimeout(timer);
    this.snapshotTimer = this.moveTimer = this.resizeTimer = null;
    if (closeWindow && win && !win.isDestroyed()) win.close();
  }

  private handleDoublePress(): void {
    const action = this.gesture.acceptPress(this.hotkeyState);
    switch (action.kind) {
      case 'start':
        void this.startRecording().then(() => {
          if (this.isRecording && this.gesture.consumeDeferredStop(action.gestureId)) this.stopRecording();
        });
        return;
      case 'cancelStartup':
        void this.cancelRecording();
        return;
      case 'stopRecording':
        this.stopRecording();
        return;
      case 'none':
        return;
    }
  }

  /** `handleTranscriptionHotkey` for a key-combination binding. */
  private async handleChordPress(): Promise<void> {
    if (!this.isVisible) {
      await this.startRecording();
      return;
    }
    if (this.session?.isStartingRecording) {
      await this.cancelRecording();
      return;
    }
    if (!this.isRecording) await this.startRecording();
    else this.stopRecording();
  }

  private toggleMinimized(): void {
    const windowId = this.windowId;
    const win = this.window;
    if (!windowId || !win) return;
    this.isMinimized = !this.isMinimized;
    void this.deps.patchTranscriptionSettings({ is_widget_minimized: this.isMinimized }).catch(() => {});
    win.setMinimizable(!this.isMinimized);
    if (this.isMinimized) {
      const bounds = win.getBounds();
      if (bounds.height > MINIMIZED_WIDGET_SIZE.height) this.savedFullSize = { width: bounds.width, height: bounds.height };
      this.deps.windowManager.setCollapsed(windowId, true, MINIMIZED_WIDGET_SIZE);
    } else {
      const saved = this.savedFullSize ?? FALLBACK_EXPANDED_WIDGET_SIZE;
      const target = { width: Math.max(saved.width, this.fullMinimumSize.width), height: Math.max(saved.height, this.fullMinimumSize.height) };
      this.deps.windowManager.setCollapsed(windowId, false, undefined, { fallbackExpandedSize: target });
    }
    this.emitSnapshot(false);
  }

  private debounceSave(kind: 'move' | 'resize'): void {
    const existing = kind === 'move' ? this.moveTimer : this.resizeTimer;
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      const win = this.window;
      if (!win || win.isDestroyed()) return;
      const bounds = win.getBounds();
      if (kind === 'resize') {
        if (this.isMinimized) return;
        this.savedFullSize = { width: bounds.width, height: bounds.height };
        void this.deps.patchTranscriptionSettings({ widget_size: [Math.round(bounds.width), Math.round(bounds.height)] }).catch(() => {});
        return;
      }
      const displayId = screen.getDisplayMatching(bounds).id;
      const position = savedPositionFor(bounds, displayId, screen.getPrimaryDisplay().bounds.height);
      void this.deps.patchTranscriptionSettings({ widget_position: position }).catch(() => {});
    }, 500);
    if (kind === 'move') this.moveTimer = timer;
    else this.resizeTimer = timer;
  }

  private async refreshSettings(): Promise<void> {
    try {
      const response = await this.deps.getJson<{ settings?: Record<string, unknown> }>('/settings/transcription');
      const raw = response.settings ?? {};
      const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
      this.settings = {
        autoPaste: raw.auto_paste === true,
        autoCloseOnPaste: raw.auto_close_on_paste === true,
        modelUnloadDelay: number(raw.model_unload_delay, this.settings.modelUnloadDelay),
        enablePushToTalk: raw.enable_push_to_talk === true,
        pushToTalkThresholdMs: number(raw.push_to_talk_threshold_ms, this.settings.pushToTalkThresholdMs),
        textReplacements: parseTextReplacementRules(raw.text_replacements),
        geometry: parseTranscriptionGeometry(raw),
      };
    } catch {
      // Keep the last settings, as `getCachedTranscriptionSettings` does.
    }
  }

  private async loadModels(): Promise<void> {
    const result = await loadTranscriptionModels(this.deps);
    this.models = result.options;
    if (result.currentModelId) this.currentModelId = result.currentModelId;
    this.scheduleSnapshot();
  }

  private async swapModel(modelId: string): Promise<void> {
    const trimmed = modelId.trim();
    if (!trimmed || trimmed === this.currentModelId) return;
    const previous = this.currentModelId;
    this.isSwapping = true;
    this.currentModelId = trimmed;
    this.scheduleSnapshot();
    try {
      const result = await swapTranscriptionModel(this.deps, trimmed);
      this.currentModelId = result.modelId;
      if (result.activationStatus === 'pending' && this.session) {
        this.session.error = 'The selected model will activate after the current transcription finishes.';
      }
    } catch (error) {
      this.currentModelId = previous;
      if (this.session) this.session.error = `Failed to switch transcription model: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.isSwapping = false;
      this.scheduleSnapshot();
    }
  }

  private pageAnchor(raw: unknown): FrameRect | null {
    if (!raw || typeof raw !== 'object' || !this.windowId) return null;
    const { x, y, width, height } = raw as Record<string, unknown>;
    if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
    return this.deps.windowManager.pageRectToScreen(this.windowId, { x: x as number, y: y as number, width: width as number, height: height as number });
  }

  private scheduleSnapshot(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.emitSnapshot(false);
    }, 16);
  }

  private emitSnapshot(force: boolean): void {
    const session = this.session;
    const windowId = this.windowId;
    if (!session || !windowId || !this.pageReady) return;
    const payload = this.snapshotPayload(session);
    const { audioLevel: _audioLevel, ...revisionPayload } = payload;
    const signature = JSON.stringify(revisionPayload);
    if (!force && signature === this.lastSignature) return;
    const firstSnapshot = this.lastSignature === null;
    this.lastSignature = signature;
    this.revision += 1;
    const type = force || firstSnapshot ? 'snapshot' : 'delta';
    this.deps.windowManager.callWindowGlobal(windowId, GLOBAL, [{ type, revision: this.revision, protocolVersion: PROTOCOL_VERSION, ...payload }]);
  }

  private snapshotPayload(session: TranscriptionSession): Record<string, unknown> {
    const theme = this.deps.getTheme();
    const bubbleMode = session.isRecording ? 'audioResponsive' : session.isProcessing ? 'processing' : 'ambient';
    const bubbleColors = session.isRecording
      ? { base: theme.recordingBase, accent: theme.recordingAccent }
      : session.isProcessing
        ? { base: theme.processingBase, accent: theme.processingAccent }
        : { base: theme.readyBase, accent: theme.readyAccent };
    return {
      isRecording: session.isRecording,
      isStartingRecording: session.isStartingRecording,
      isProcessingRecording: session.isProcessing,
      isConnected: session.isConnected,
      isModelReady: session.isModelReady,
      isModelLoading: session.isModelLoading,
      error: session.error,
      transcriptionText: session.transcriptionText,
      audioLevel: session.audioLevel,
      elapsedSeconds: session.elapsedSeconds,
      isMinimized: this.isMinimized,
      canToggleRecording: session.canToggleRecording,
      currentTranscriptionModelId: this.currentModelId,
      availableTranscriptionModels: this.models.map(({ id, displayName, isApiModel }) => ({ id, displayName, isApiModel })),
      isSwappingTranscriptionModel: this.isSwapping,
      hotkeyDisplayString: hotkeyDisplayString(this.deps.getHotkeyBinding()),
      bubbleMode,
      bubbleColors,
    };
  }
}
