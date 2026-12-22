import type { AuthService } from '../auth/authService';
import { HotkeyRecorder } from '../hotkeys/hotkeyRecorder';
import { readHotkeySystemState } from '../hotkeys/hotkeySystemState';
import type { ConnectionSecretStore } from '../settingsBridges/connections/connectionsModel';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { BackendHotkeyBinding } from '../hotkeys/hotkeySync';
import { HelperHotkeySync } from '../nativeHelper/helperHotkeySync';
import { broadcastThemeToWindows } from '../appearance/themeBroadcast';
import { agentTaskInitPayload, boardInitPayload, filePreviewInitPayload } from './rendererInitPayloads';
import type { TranscriptionWidgetHost } from '../transcription/transcriptionWidgetHost';
import { isSettingsBridge, SettingsBridgeHandlers } from '../settingsBridges/settingsBridgeHandlers';
import type { AssistantSessionBundle } from '../assistantSession/assistantSessionBundle';
import type { HostDefaults } from '../hostDefaults';
import { MeetingCoordinator, type MeetingClipboardContent } from '../meeting/meetingCoordinator';
import type { MeetingNativeDeps } from '../meeting/meetingSessionAssembly';
import { BoardEmbeddingHost } from '../board/boardEmbeddingHost';
import { AgentTaskHost } from '../agentTaskResult/agentTaskHost';
import { BackgroundJobQuitGate } from '../app/backgroundJobQuitGate';
import { HostFirstInit } from './hostFirstInit';
import type { HostWidgetState } from '../backend/hostWebSocket';
import { MiniPanelHost } from '../windows/miniPanelHost';
import type { AgentTaskCaptureWindow } from '../agentTaskCapture/agentTaskCaptureWindow';
import type { AgentTaskFollowUpCaptures } from '../agentTaskCapture/agentTaskFollowUpCapture';
import type { AgentTaskCaptureCoordinator } from '../agentTaskCapture/agentTaskCaptureCoordinator';

export interface AgentTaskCaptureBundle {
  window: AgentTaskCaptureWindow;
  followUps: AgentTaskFollowUpCaptures;
  coordinator: AgentTaskCaptureCoordinator;
}

/** `colorToRgbTriplet`: the "r, g, b" string the mini panels use for translucent processing fills, truncated as Swift does. */
function hexToRgbTriplet(hex: string): string {
  const value = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!value) return '29, 78, 216';
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16)).join(', ');
}

/** Pages that, like `AgentTaskResultWebView`, are initialized by the host as soon as they load and acknowledge afterwards. */
const HOST_FIRST_AGENT_TASK_KINDS = new Set(['agentTaskResult', 'detachedAgentTaskResult']);

export interface FilePreviewWindowRequest {
  path: string;
  agentTaskId?: string;
  rootTaskId?: string;
}
import { TextSizeShortcutController } from '../appearance/textSizeShortcut';
import {
  backendAppearanceToUiSettings,
  uiAppearanceToBackendPayload,
  buildFontPayload,
  buildThemeFromAppearanceSettings,
  DEFAULT_UI_APPEARANCE_SETTINGS,
  type BackendAppearanceSettings,
  type BasilFontPayload,
  type BasilThemePayload,
  type UiAppearanceSettings,
} from '../appearance/themeCoordinator';
import type { BasilTrayController } from '../tray/trayController';
import { trayIconFilename, type TrayStateMachine } from '../tray/trayManager';
import type { WindowManager } from '../windows/windowManager';
import type { ModelDownloadHost } from '../models/modelDownloadHost';
import type { BasilBoardHost } from '../board/basilBoardHost';
import type { MeetingDetectedPanelHost } from '../meeting/meetingDetectedPanelHost';
import type { VoiceModeCoordinator } from '../voiceMode/voiceModeCoordinator';
import type { VoiceModeWindowHost } from '../voiceMode/voiceModeHost';
import type { ActivityCaptureServices } from '../settingsBridges/activityCapturePanel';
import type { DiagnosticLoggingControl } from '../settingsBridges/homeSettingsPanel';
import { TrayFeatureState } from '../tray/trayFeatureState';
import { ProfileEditorHost } from '../panels/profileEditorHost';
import type { AudioFileUploadHost } from '../audioFileUpload/audioFileUploadHost';
import type { LocalWebPreviewHost } from '../localWebPreview/localWebPreviewHost';
import type { LocalWebPreviewRequest } from '../localWebPreview/localWebPreviewLogic';
import { PowerUserGuideHost } from '../panels/powerUserGuideHost';
import { ReconciliationWorkspaceHost } from '../panels/reconciliationWorkspaceHost';
import type { SetupBundle } from '../setup/setupBundle';

export interface RendererInitCoordinatorDeps {
  /** Takes general settings just read or saved, so every open page writes dates the user's way. */
  dateDisplayChanged: (settings: Record<string, unknown>) => void;
  auth: AuthService;
  connectionSecrets: ConnectionSecretStore;
  api: BackendApiClient;
  windowManager: WindowManager;
  trayController: BasilTrayController;
  trayState: TrayStateMachine;
  getBackendPort: () => string;
  readStartupProgress: () => string | null;
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  openExternalUrl: (url: string) => Promise<void>;
  /** `data:image/png;base64,...` for a staged `StatusBarIcon_*.png`, or null when it is missing. */
  readStatusIconDataUrl: (filename: string) => string | null;
  getHostToken: () => string | null;
  defaults: HostDefaults;
  meetingNative: MeetingNativeDeps;
  writeClipboard: (content: MeetingClipboardContent) => void;
  /** `NSOpenPanel` for files and folders, attached to the window; resolves the chosen paths. */
  pickPaths: (windowId: string, options: { prompt: string; message: string }) => Promise<string[]>;
  /** `NSSavePanel` for a Markdown file, attached to the window; resolves the chosen path or null. */
  pickSavePath: (windowId: string, filenameSuggestion: string) => Promise<string | null>;
  writeTextFile: (filePath: string, text: string) => Promise<void>;
  diagnosticLogging: DiagnosticLoggingControl;
  /** `ProblemReportService.reportChoosingDestination` for the given source. */
  reportProblem: (source: string) => Promise<void>;
  /** `BasilRuntimeProfile.suppressesAmbientBehavior`: no hotkeys at startup and no mini panels driven by backend events. */
  suppressesAmbientBehavior?: boolean;
  validationSessionRoot?: () => string | null;
}

const STATUS_ICON_WINDOW_KINDS = new Set(['basilBoard']);

/**
 * Coordinates live backend hydration (appearance theme, hotkeys, tray flags) and dispatches
 * the exact `onInit` / `onEvent({ type: 'init' })` / `onThemeChanged` payloads for EVERY Basil
 * window so no renderer ever stalls on "Waiting for host..." or uses default white fallback styles.
 */
export class RendererInitCoordinator {
  private appearanceSettings: UiAppearanceSettings = { ...DEFAULT_UI_APPEARANCE_SETTINGS };
  private currentTheme: BasilThemePayload;
  private currentFonts: BasilFontPayload;
  private appearanceRevision = 1;
  readonly settingsHandlers: SettingsBridgeHandlers;
  /** Cmd+=, Cmd+-, and Cmd+0 in any Basil window. */
  readonly textSize = new TextSizeShortcutController({
    currentSettings: () => this.settingsHandlers.savedAppearance(),
    applySettings: (settings) => {
      this.settingsHandlers.setPersistedAppearance(settings);
      this.applyUiAppearance(settings, true);
      this.settingsHandlers.appearanceCacheUpdated();
    },
    persistSettings: async (settings) => {
      await this.deps.api.putJson('/settings/appearance', uiAppearanceToBackendPayload(settings));
    },
    applyToUnsavedDraft: (shortcut) => this.settingsHandlers.applyTextSizeShortcutToDraft(shortcut),
    loadSettings: async () => {
      const response = await this.deps.api.getJson<{ settings?: BackendAppearanceSettings }>('/settings/appearance');
      return response?.settings ? backendAppearanceToUiSettings(response.settings) : null;
    },
  });
  private assistantSessionBundle: AssistantSessionBundle | null = null;
  readonly meetings: MeetingCoordinator;
  private readonly meetingRecordingListeners = new Set<(isRecording: boolean) => void>();
  private readonly meetingRecordingStartListeners = new Set<() => void>();
  readonly boardEmbedding: BoardEmbeddingHost;
  readonly agentTasks: AgentTaskHost;
  readonly quitGate: BackgroundJobQuitGate;
  readonly miniPanels: MiniPanelHost;
  readonly trayFeatures: TrayFeatureState;
  readonly profileEditors: ProfileEditorHost;
  readonly reconciliationWorkspace: ReconciliationWorkspaceHost;
  readonly powerUserGuide: PowerUserGuideHost;
  /** `AudioCaptureService.activeRecordingOwners` plus the transcription and Dill recordings `checkCanAcceptAgentTask` also reads. */
  private readonly recordingOwners = new Set<string>();
  private readonly hostFirst: HostFirstInit;
  private filePreviewRequest: FilePreviewWindowRequest | null = null;
  private transcription: TranscriptionWidgetHost | null = null;
  private readonly hotkeys: HelperHotkeySync;
  readonly hotkeyRecorder: HotkeyRecorder;
  private agentTaskCapture: AgentTaskCaptureBundle | null = null;
  private basilBoard: BasilBoardHost | null = null;

  constructor(private readonly deps: RendererInitCoordinatorDeps) {
    this.trayFeatures = new TrayFeatureState({
      api: deps.api,
      updateFlags: (patch) => deps.trayController.updateFlags(patch),
      updateTrayState: (patch) => deps.trayState.update(patch),
    });
    this.hostFirst = new HostFirstInit({
      deliver: (windowId, globalPath, args) => deps.windowManager.callWindowGlobalChecked(windowId, globalPath, args),
    });
    this.quitGate = new BackgroundJobQuitGate({
      api: deps.api,
      windowManager: deps.windowManager,
      hostFirst: this.hostFirst,
      getInitConfig: () => {
        const port = Number(deps.getBackendPort()) || 8000;
        return { port, wsUrl: `ws://127.0.0.1:${port}/ws`, theme: this.currentTheme, fonts: this.currentFonts };
      },
    });
    deps.windowManager.onPageLoaded((windowId) => this.onPageLoaded(windowId));
    const initial = buildThemeFromAppearanceSettings(this.appearanceSettings);
    this.currentTheme = initial.theme;
    this.currentFonts = initial.fonts;

    this.boardEmbedding = new BoardEmbeddingHost(deps.windowManager);
    this.agentTasks = new AgentTaskHost({
      api: deps.api,
      windowManager: deps.windowManager,
      navigateBoardToOrigin: (originType, originId) => {
        // `AgentTaskOriginNavigator`: a To-Do origin opens the detached To-Dos window.
        if (this.basilBoard?.openOrFocusDetachedTab('todos', { originType, originId })) return;
        const board = deps.windowManager.openOrFocus('basilBoard');
        deps.windowManager.callWhenReady(board.windowId, 'window.basilBoardBridge.onNavigateToAgentTaskOrigin', [
          { originType, originId },
        ]);
      },
      openMeetingWorkspace: (meetingId) => {
        void this.meetings.selectMeeting(meetingId);
      },
      openConversation: (conversationId) => {
        deps.windowManager.openOrFocus('conversation', { conversationId });
      },
      validationSessionRoot: deps.validationSessionRoot,
    });
    this.boardEmbedding.setActivitySources({
      detachedAgentRootIds: () => this.agentTasks.detachedRootTaskIds,
      meetingActivity: () => this.meetings.boardActivity(),
    });
    this.agentTasks.onDetachedRootsChanged(() => this.boardEmbedding.publishActivity());
    this.miniPanels = new MiniPanelHost({
      api: deps.api,
      windowManager: deps.windowManager,
      agentTasks: this.agentTasks,
      hostFirst: this.hostFirst,
      getPort: () => Number(deps.getBackendPort()) || 8000,
      getPanelTheme: () => ({ ...this.currentTheme, processingRgb: hexToRgbTriplet(this.currentTheme.processingBase) }),
      getFonts: () => this.currentFonts,
      refreshAmbientSuggestionState: () => this.trayFeatures.refreshAmbientSuggestions(),
      openAssistantSession: (request) => this.assistantSessionBundle?.window.showSeeded(request),
    });
    this.meetings = new MeetingCoordinator({
      api: deps.api,
      windowManager: deps.windowManager,
      defaults: deps.defaults,
      native: deps.meetingNative,
      getTheme: () => this.currentTheme,
      getFonts: () => this.currentFonts,
      getPort: () => Number(deps.getBackendPort()) || 8000,
      getHostToken: deps.getHostToken,
      writeClipboard: deps.writeClipboard,
      openTodo: (todoId) => this.agentTasks.openOrigin('todo', todoId),
      openAgentTask: (agentTaskId) => this.agentTasks.showExistingAgentTask(agentTaskId),
      openSettings: () => deps.windowManager.openOrFocus('settings'),
      openAssistantSession: (request) => this.assistantSessionBundle?.window.showSeeded(request),
      embeddedMeetingsHostWindowId: () => this.boardEmbedding.embeddedMeetingsHostWindowId(),
      recordingStateChanged: (isRecording) => {
        for (const listener of this.meetingRecordingListeners) listener(isRecording);
      },
      recordingDidStart: () => {
        for (const listener of this.meetingRecordingStartListeners) listener();
      },
      activityChanged: () => this.boardEmbedding.publishActivity(),
      chrome: {
        openExternalUrl: (url) => void deps.openExternalUrl(url),
        pickPaths: deps.pickPaths,
        pickSavePath: deps.pickSavePath,
        writeTextFile: deps.writeTextFile,
        openDetachedAgentTaskWindow: (rootTaskId) => this.agentTasks.openDetached(rootTaskId),
        openDetachedConversation: (conversationId) => this.openDetachedConversation(conversationId),
        openOrigin: (originType, originId) => void this.agentTasks.openOrigin(originType, originId),
      },
    });
    this.boardEmbedding.setMeetingsTeardownHook(() => this.meetings.retainForBoardIfBusy());

    const editorDeps = {
      windowManager: deps.windowManager,
      startHostFirstInit: (windowId: string, globalPath: string, build: () => unknown[]) => this.hostFirst.start(windowId, globalPath, build),
      stopHostFirstInit: (windowId: string) => this.hostFirst.stop(windowId),
      getPort: () => Number(deps.getBackendPort()) || 8000,
      getTheme: () => this.currentTheme,
      getFonts: () => this.currentFonts,
    };
    this.profileEditors = new ProfileEditorHost({ ...editorDeps, showExistingAgentTask: (agentTaskId) => this.agentTasks.showExistingAgentTask(agentTaskId) });
    this.reconciliationWorkspace = new ReconciliationWorkspaceHost({ ...editorDeps, api: deps.api });
    this.powerUserGuide = new PowerUserGuideHost({
      windowManager: deps.windowManager,
      api: deps.api,
      currentBindings: () => this.hotkeys.bindings,
      getTheme: () => this.currentTheme,
      getFonts: () => this.currentFonts,
    });
    deps.windowManager.onPresentationClosed((windowId) => {
      if (windowId === 'settings') this.settingsHandlers.handleSettingsClosed();
    });

    this.hotkeys = new HelperHotkeySync({
      api: deps.api,
      trayController: deps.trayController,
      trayState: deps.trayState,
      forwardToNativeHelper: deps.forwardToNativeHelper,
      synchronized: () => void this.powerUserGuide.hotkeysMayHaveChanged(),
      ignoresEnableAtStartup: deps.suppressesAmbientBehavior === true,
    });
    this.hotkeyRecorder = new HotkeyRecorder({
      contentsFor: (windowId) => deps.windowManager.webContentsFor(windowId),
      suspendHotkeys: () => this.hotkeys.setSuspended(true),
      resumeHotkeys: () => this.hotkeys.setSuspended(false),
    });
    this.settingsHandlers = new SettingsBridgeHandlers({
      api: deps.api,
      openProfileEditor: (request, onClose) => this.profileEditors.open(request, onClose),
      reconciliation: this.reconciliationWorkspace,
      callWindowGlobal: (windowId, globalPath, args) =>
        deps.windowManager.callWindowGlobal(windowId, globalPath, args),
      runWindowScript: (windowId, script) => deps.windowManager.runWindowScript(windowId, script),
      forwardToNativeHelper: deps.forwardToNativeHelper,
      openWindow: (kind, query) => {
        if (kind === 'transcriptionWidget' && this.transcription) void this.transcription.show(false);
        else if (kind === 'setupAssistant' && this.setup) void this.setup.flow.presentAssistant();
        else if (!this.openOwnedWindow(kind)) deps.windowManager.openOrFocus(kind, query);
      },
      openExternalUrl: deps.openExternalUrl,
      auth: deps.auth,
      dateDisplayChanged: deps.dateDisplayChanged,
      connectionSecrets: deps.connectionSecrets,
      getAppearanceState: () => ({
        settings: this.appearanceSettings,
        theme: this.currentTheme,
        fonts: this.currentFonts,
        revision: this.appearanceRevision,
      }),
      applyAppearanceState: (settings, persistRevision = true) => {
        this.applyUiAppearance(settings, persistRevision);
      },
      syncHotkeysToHelper: () => this.syncHotkeysToHelper(),
      hotkeyRecorder: this.hotkeyRecorder,
      readHotkeySystemState: () => readHotkeySystemState(deps.forwardToNativeHelper),
      syncTrayFlagsFromBackend: () => this.syncTrayFlagsFromBackend(),
      activityCaptureServices: () => this.activityCaptureServices,
      diagnosticLogging: deps.diagnosticLogging,
      reportProblem: deps.reportProblem,
    });

    deps.trayState.onChange((_state, filename) => {
      for (const windowId of deps.windowManager.listOpenWindowIds()) {
        const rec = deps.windowManager.getRecord(windowId);
        if (rec && STATUS_ICON_WINDOW_KINDS.has(rec.spec.id)) this.emitStatusIcon(windowId, filename);
      }
    });
  }

  /** Port of `BasilBoardWebView.emitCurrentStatusIcon`: the board's Basil bubble shows the same image as the menu bar. */
  private emitStatusIcon(windowId: string, filename: string): void {
    const dataUrl = this.deps.readStatusIconDataUrl(filename);
    if (!dataUrl) return;
    this.deps.windowManager.callWindowGlobal(windowId, 'window.basilBoardBridge.onStatusIconChanged', [{ dataUrl }]);
  }

  /** `liveTranscriptionRecordingStateDidChange`: every real change of the meeting recorder's `isRecording`. */
  onMeetingRecordingChanged(listener: (isRecording: boolean) => void): () => void {
    this.meetingRecordingListeners.add(listener);
    return () => this.meetingRecordingListeners.delete(listener);
  }

  /** `liveTranscriptionRecordingDidStart`: a meeting recording genuinely started. */
  onMeetingRecordingDidStart(listener: () => void): () => void {
    this.meetingRecordingStartListeners.add(listener);
    return () => this.meetingRecordingStartListeners.delete(listener);
  }

  /** `DetachedConversationThreadWindowManager.open`: one detached thread window per conversation, reused when it is already open. */
  openDetachedConversation(conversationId: string): void {
    for (const windowId of this.deps.windowManager.listOpenWindowIds()) {
      const record = this.deps.windowManager.getRecord(windowId);
      if (record?.spec.id === 'detachedConversation' && record.pendingQuery?.conversationId === conversationId && !record.browserWindow.isDestroyed()) {
        this.deps.windowManager.applyVerb(windowId, 'show');
        return;
      }
    }
    this.deps.windowManager.openOrFocus('detachedConversation', { conversationId });
  }

  setRecordingOwner(owner: string, recording: boolean): void {
    if (recording) this.recordingOwners.add(owner);
    else this.recordingOwners.delete(owner);
  }

  /** `checkCanAcceptAgentTask`: any recording other than Paprika's own blocks a new task. */
  canAcceptAgentTask(): boolean {
    return [...this.recordingOwners].every((owner) => owner === 'agentTask');
  }

  agentTaskWidgetState(): HostWidgetState {
    return this.agentTasks.widgetState(this.canAcceptAgentTask());
  }

  /** `handleActivityCaptureUpdated`: re-read the authoritative state for the menu item and status icon. */
  refreshActivityCaptureState(): Promise<void> {
    return this.trayFeatures.refreshActivityCapture();
  }

  /** Backend events the host reacts to (the `NotificationCenter` fan-out in `WebSocketService`). */
  handleBackendEvent(eventType: string, json: Record<string, unknown>): void {
    this.agentTaskCapture?.coordinator.handleBackendEvent(eventType, json);
    if (!this.deps.suppressesAmbientBehavior) this.miniPanels.handleBackendEvent(eventType, json);
    this.meetingDetection?.handleBackendEvent(eventType, json);
    this.meetings.handleBackendEvent(eventType, json);
    this.settingsHandlers.handleBackendEvent(eventType, json);
  }

  /** `{event, data}` transcription broadcasts, which Transcription History's retranscription progress also observes. */
  handleTranscriptionEvent(event: string, json: Record<string, unknown>): void {
    this.settingsHandlers.handleBackendEvent(event, json);
  }

  /** Paprika capture is built in `index.ts`, after the microphone it records with. */
  setAgentTaskCapture(bundle: AgentTaskCaptureBundle): void {
    this.agentTaskCapture = bundle;
  }

  get agentTaskCaptureBundle(): AgentTaskCaptureBundle | null {
    return this.agentTaskCapture;
  }

  private modelDownloads: ModelDownloadHost | null = null;

  setModelDownloads(host: ModelDownloadHost): void {
    this.modelDownloads = host;
  }

  setBasilBoardHost(host: BasilBoardHost): void {
    this.basilBoard = host;
  }

  private meetingDetection: MeetingDetectedPanelHost | null = null;

  /** `registerMeetingDetectedMiniPanelObserver` and `registerRecordingDidStartObserver`. */
  setMeetingDetection(host: MeetingDetectedPanelHost): void {
    this.meetingDetection = host;
    this.onMeetingRecordingDidStart(() => host.hideForActiveRecording());
  }

  private voiceMode: VoiceModeWindowHost | null = null;

  /** Voice Mode needs the helper's audio engine, so `index.ts` builds it; a meeting recording suspends it. */
  setVoiceMode(host: VoiceModeWindowHost, coordinator: VoiceModeCoordinator): void {
    this.voiceMode = host;
    this.onMeetingRecordingChanged(() => coordinator.meetingRecordingChanged());
  }

  private activityCaptureServices: ActivityCaptureServices | null = null;

  /** Window capture and the capture eligibility gate live in `index.ts`; the Activity Capture tab's test capture and idle settings use them. */
  setActivityCaptureServices(services: ActivityCaptureServices): void {
    this.activityCaptureServices = services;
  }

  /** The mini panels' theme: the app theme plus the processing color as an RGB triplet. */
  getPanelTheme(): Record<string, unknown> {
    return { ...this.currentTheme, processingRgb: hexToRgbTriplet(this.currentTheme.processingBase) };
  }

  get basilBoardHost(): BasilBoardHost | null {
    return this.basilBoard;
  }

  /** Delivers a model picked in the transient popover to the window that asked. */
  handleModelSelected(windowId: string, handlerName: string, modelId: string): void {
    if (handlerName === 'agentTaskCaptureBridge') {
      this.agentTaskCapture?.window.setSelectedModel(windowId, modelId);
    } else if (handlerName === 'assistantSessionBridge') {
      this.assistantSessionBundle?.window.selectModel(windowId, modelId);
    } else if (handlerName === 'ambientSuggestionsBridge') {
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAmbientSuggestions.modelSelected', [modelId]);
    }
  }

  /** Dill, built once the helper and microphone exist. */
  setAssistantSessions(bundle: AssistantSessionBundle): void {
    this.assistantSessionBundle = bundle;
  }

  get assistantSessions(): AssistantSessionBundle | null {
    return this.assistantSessionBundle;
  }

  /** Opens a window whose host owns how it is shown; false for a plain window. */
  openOwnedWindow(kind: string): boolean {
    if (kind === 'powerUserGuide') {
      this.powerUserGuide.show();
      return true;
    }
    if (kind === 'audioFileUpload' && this.audioFileUpload) {
      this.audioFileUpload.show();
      return true;
    }
    return false;
  }

  private audioFileUpload: AudioFileUploadHost | null = null;

  /** Built in the main entry, which owns the file dialog and the clipboard. */
  setAudioFileUpload(host: AudioFileUploadHost): void {
    this.audioFileUpload = host;
  }

  private localWebPreview: LocalWebPreviewHost | null = null;

  /** Built in the main entry, which owns the preview file scheme. */
  setLocalWebPreview(host: LocalWebPreviewHost): void {
    this.localWebPreview = host;
  }

  openLocalWebPreview(request: LocalWebPreviewRequest): void {
    this.localWebPreview?.open(request);
  }

  /** A backend hotkey binding by id, such as `agent_task`. */
  hotkeyBinding(bindingId: string): BackendHotkeyBinding | null {
    return this.hotkeys.binding(bindingId);
  }

  getTheme(): BasilThemePayload {
    return this.currentTheme;
  }

  getFonts(): BasilFontPayload {
    return this.currentFonts;
  }

  getTextScale(): number {
    return this.currentTheme.textScale;
  }

  getBlueprintReveal(): boolean {
    return this.appearanceSettings.blueprintReveal;
  }

  getActiveHotkeysCount(): number {
    return this.hotkeys.activeHotkeysCount;
  }

  applyBackendAppearancePayload(raw: BackendAppearanceSettings): void {
    const uiSettings = backendAppearanceToUiSettings(raw);
    this.settingsHandlers.setPersistedAppearance(uiSettings);
    this.applyUiAppearance(uiSettings, true);
  }

  private applyUiAppearance(settings: UiAppearanceSettings, bumpRevision: boolean): void {
    this.appearanceSettings = { ...settings };
    const built = buildThemeFromAppearanceSettings(this.appearanceSettings);
    this.currentTheme = built.theme;
    this.currentFonts = built.fonts;
    if (bumpRevision) {
      this.appearanceRevision += 1;
    }
    this.broadcastThemeToAllWindows();
  }

  async hydrateAllFromBackend(): Promise<void> {
    await Promise.all([
      this.hydrateAppearanceFromBackend(),
      this.syncHotkeysToHelper(),
      this.syncTrayFlagsFromBackend(),
    ]);
  }

  async hydrateAppearanceFromBackend(): Promise<boolean> {
    try {
      const res = await this.deps.api.getJson<{ settings?: BackendAppearanceSettings }>(
        '/settings/appearance',
      );
      if (res?.settings) {
        this.applyBackendAppearancePayload(res.settings);
        return true;
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(
        '[BasilDesktop] Failed to hydrate appearance from backend:',
        err instanceof Error ? err.message : String(err),
      );
    }
    return false;
  }

  syncHotkeysToHelper(): Promise<void> {
    return this.hotkeys.sync();
  }

  setHotkeysEnabled(enabled: boolean): Promise<void> {
    return this.hotkeys.setEnabled(enabled);
  }

  attachTranscriptionHost(host: TranscriptionWidgetHost): void {
    this.transcription = host;
  }

  /** The `transcribe_audio` binding the widget shows next to its record button. */
  transcriptionHotkeyBinding(): BackendHotkeyBinding | null {
    return this.hotkeys.binding('transcribe_audio');
  }

  setCancelRecordingSourceActive(source: string, active: boolean): void {
    this.hotkeys.setCancelRecordingSourceActive(source, active);
  }

  /** Re-reads every tray feature's menu and icon state from the backend. */
  syncTrayFlagsFromBackend(): Promise<void> {
    return this.trayFeatures.refreshAll();
  }


  broadcastThemeToAllWindows(): void {
    broadcastThemeToWindows(this.deps.windowManager, this.currentTheme, this.currentFonts, {
      agentTaskCapture: () => this.agentTaskCapture?.window.refreshAppearance(),
      transcriptionWidget: () => this.transcription?.themeChanged(),
      profileEditor: () => this.profileEditors.refreshAppearance(),
      skillReconciliation: () => this.reconciliationWorkspace.refreshAppearance(),
      powerUserGuide: () => this.powerUserGuide.refreshAppearance(),
      audioFileUpload: () => this.audioFileUpload?.refreshAppearance(),
      localWebPreview: () => this.localWebPreview?.refreshAppearance(),
      modelDownloads: () => this.modelDownloads?.refreshAppearance(),
      meetingDetected: () => this.meetingDetection?.refreshAppearance(),
      assistantSession: () => this.assistantSessionBundle?.window.refreshAppearance(),
      assistantOutputHistory: () => this.assistantSessionBundle?.history.refreshAppearance(),
    });
    this.meetings.themeChanged();
    this.setup?.refreshAppearance();
  }

  /** Sends the page its init, then delivers anything queued for it, as Swift's `dispatchOrQueueWebCommand` flushes after the init. */
  handleRendererReady(windowId: string, handlerName: string, readyBody?: Record<string, unknown>): void {
    if (handlerName === 'miniPanelBridge' && this.miniPanels.handleScheduledRunIntent(windowId, { type: 'reactReady' })) return;
    if (handlerName === 'ambientSuggestionsBridge' && this.miniPanels.handleSuggestionIntent(windowId, { type: 'ambientPanelReady' })) return;
    this.sendRendererInit(windowId, handlerName, readyBody);
    this.deps.windowManager.markRendererReady(windowId);
  }

  private sendRendererInit(windowId: string, handlerName: string, readyBody?: Record<string, unknown>): void {
    if (isSettingsBridge(handlerName)) {
      void this.settingsHandlers.handleReady(windowId, handlerName);
      return;
    }

    const record = this.deps.windowManager.getRecord(windowId);

    switch (handlerName) {
      case 'startupLoadingWindowBridge':
        this.deps.windowManager.callWindowGlobal(windowId, 'window.basilStartupLoadingWindow.onInit', [
          { theme: this.currentTheme, fonts: this.currentFonts, message: this.deps.readStartupProgress() || 'Starting Basil...' },
        ]);
        return;

      case 'basilBoardBridge': {
        const initPayload = boardInitPayload(this.backendPort(), this.appearance(), record?.spec.id, record?.pendingQuery);
        this.deps.windowManager.callWindowGlobal(windowId, 'window.basilBoardBridge.onInit', [initPayload]);
        if (record && STATUS_ICON_WINDOW_KINDS.has(record.spec.id)) {
          this.emitStatusIcon(windowId, trayIconFilename(this.deps.trayState.getState()));
        }
        this.basilBoard?.boardDidInit(windowId);
        this.boardEmbedding.boardDidInit(windowId);
        return;
      }

      case 'agentTaskCaptureBridge':
        this.agentTaskCapture?.window.handlePageReady(windowId);
        return;

      case 'agentTaskBridge': {
        // `resultWidgetReady` is the page's acknowledgment of an init the host already sent on load; send one here only if none reached this page.
        if (!HOST_FIRST_AGENT_TASK_KINDS.has(this.deps.windowManager.getWindowKind(windowId) ?? '')) return;
        this.hostFirst.stop(windowId);
        if (!this.hostFirst.hasSentInit(windowId)) {
          this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onInit', [this.agentTaskInitPayload(windowId)]);
          this.hostFirst.markDelivered(windowId);
        }
        this.agentTasks.afterAgentTaskInit(windowId);
        return;
      }

      case 'transcriptionWidgetBridge':
        this.transcription?.handlePageReady(windowId);
        return;

      case 'assistantSessionBridge':
        this.assistantSessionBundle?.window.handlePageReady(windowId, readyBody);
        return;

      case 'assistantOutputHistoryBridge':
        this.assistantSessionBundle?.history.handlePageReady(windowId);
        return;

      case 'meetingBridge':
        this.meetings.presentationReady(windowId, readyBody?.protocolVersion);
        return;

      case 'voiceModePanelBridge':
        this.voiceMode?.handleIntent(windowId, readyBody ?? {});
        return;

      default:
        break;
    }
  }

  private backendPort(): number {
    return Number(this.deps.getBackendPort()) || 8000;
  }

  private appearance(): { theme: BasilThemePayload; fonts: BasilFontPayload } {
    return { theme: this.currentTheme, fonts: this.currentFonts };
  }

  private agentTaskInitPayload(windowId: string): Record<string, unknown> {
    const record = this.deps.windowManager.getRecord(windowId);
    return agentTaskInitPayload({
      port: this.backendPort(),
      appearance: this.appearance(),
      pendingQuery: record?.pendingQuery,
      windowId,
      embedded: this.deps.windowManager.isEmbeddedView(windowId),
      pinned: record ? record.pinned : null,
      taskChainExpansion: this.appearanceSettings.agentTaskChainExpansion,
      detachedRootTaskId: this.agentTasks.detachedRootTaskIdFor(windowId) ?? null,
      standaloneFields: this.agentTasks.standaloneInitFields(windowId),
    });
  }

  /** `webView(_:didFinish:)` for the host-first pages. */
  private onPageLoaded(windowId: string): void {
    const kind = this.deps.windowManager.getWindowKind(windowId) ?? '';
    if (HOST_FIRST_AGENT_TASK_KINDS.has(kind)) {
      this.hostFirst.start(windowId, 'window.basilAgentTask.onInit', () => [this.agentTaskInitPayload(windowId)]);
    } else if (kind === 'filePreview' && this.filePreviewRequest) {
      this.startFilePreviewInit(windowId);
    }
  }

  /** Port of `AgentTaskFilePreviewWindowController.open`: one preview window, re-initialized with each file it is asked to show. */
  openFilePreviewWindow(request: FilePreviewWindowRequest): void {
    this.filePreviewRequest = request;
    const record = this.deps.windowManager.openOrFocus('filePreview');
    if (!record.browserWindow.webContents.isLoading()) this.startFilePreviewInit(record.windowId);
  }

  private startFilePreviewInit(windowId: string): void {
    this.hostFirst.start(windowId, 'window.basilAgentTask.onFilePreviewInit', () => [filePreviewInitPayload(this.backendPort(), this.appearance(), this.filePreviewRequest)]);
  }

  onHelperPermissionsChanged(permission: string): void {
    this.settingsHandlers.onPermissionsChanged(permission);
    this.setup?.permissionsChanged();
  }

  private setup: SetupBundle | null = null;

  /** The setup windows' host is built after this coordinator, because it records hotkeys and saves them through it. */
  setSetupBundle(bundle: SetupBundle): void {
    this.setup = bundle;
  }

  handleBridgeIntent(
    windowId: string,
    handlerName: string,
    body: Record<string, unknown>,
  ): void {
    if (this.setup?.handleMessage(windowId, handlerName, body)) return;
    if (isSettingsBridge(handlerName)) {
      void this.settingsHandlers.handleIntent(windowId, handlerName, body);
      return;
    }
    if (handlerName === 'transcriptionWidgetBridge') {
      this.transcription?.handleIntent(windowId, body);
      return;
    }
    if (handlerName === 'basilProfileEditor' && this.profileEditors.handleIntent(windowId, body)) return;
    if (handlerName === 'basilReconciliation') return;
    if (handlerName === 'powerUserGuidePanelBridge') {
      this.powerUserGuide.handleMessage(body);
      return;
    }
    if (handlerName === 'audioFileUploadBridge') {
      this.audioFileUpload?.handleMessage(windowId, body);
      return;
    }
    if (handlerName === 'localWebPreviewBridge') {
      this.localWebPreview?.handleMessage(windowId, body);
      return;
    }
    if (handlerName === 'modelDownloadPanelBridge') {
      this.modelDownloads?.handleIntent(body);
      return;
    }
    if (handlerName === 'meetingDetectedPanelBridge' && this.meetingDetection?.handleIntent(body)) return;
    if (handlerName === 'voiceModePanelBridge' && this.voiceMode?.handleIntent(windowId, body)) return;
    if (handlerName === 'agentTaskCaptureBridge' && this.agentTaskCapture?.window.handleIntent(windowId, body)) return;
    if (handlerName === 'agentTaskBridge' && this.agentTaskCapture) {
      if (body.type === 'agentStatusChanged') {
        this.agentTaskCapture.followUps.updateStatus(windowId, {
          agentTaskId: typeof body.agentTaskId === 'string' && body.agentTaskId ? body.agentTaskId : null,
          isProcessing: body.isProcessing === true,
          supportsFollowUp: body.supportsFollowUp === true,
        });
      }
      if (this.agentTaskCapture.followUps.handleIntent(windowId, body)) return;
    }
    if (handlerName === 'assistantSessionBridge' && this.assistantSessionBundle?.window.handleIntent(windowId, body)) return;
    if (handlerName === 'assistantOutputHistoryBridge' && this.assistantSessionBundle?.history.handleIntent(windowId, body)) return;
    if (handlerName === 'miniPanelBridge' && this.miniPanels.handleScheduledRunIntent(windowId, body)) return;
    if (handlerName === 'ambientSuggestionsBridge' && this.miniPanels.handleSuggestionIntent(windowId, body)) return;
    if (handlerName === 'agentTaskBridge' && this.quitGate.handleIntent(windowId, body)) return;
    if (handlerName === 'agentTaskBridge' && this.agentTasks.handleIntent(windowId, body)) return;
    if (
      (handlerName === 'basilBoardBridge' || handlerName === 'meetingBridge') &&
      ['openDetachedAgentTaskWindow', 'openExistingAgentTaskWidget', 'showAgentTaskFromHome'].includes(String(body.type ?? '')) &&
      this.agentTasks.handleIntent(windowId, body)
    ) {
      return;
    }
    if (handlerName === 'meetingBridge' && this.meetings.handleIntent(windowId, body)) return;
    if (handlerName === 'basilBoardBridge' && this.basilBoard?.handleIntent(windowId, body)) return;
    if (handlerName === 'basilBoardBridge' && this.boardEmbedding.handleBoardIntent(windowId, body)) return;
    // eslint-disable-next-line no-console
    console.debug(`[BasilDesktop] Unhandled ${handlerName} intent from ${windowId}: ${String(body.type ?? body.action ?? '')}`);
  }
}
