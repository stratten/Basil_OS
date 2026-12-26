import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { clipboard, dialog, nativeImage } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { ProfileEditorRequest } from '../panels/profileEditorHost';
import { ActivityCaptureSettingsPanel, type ActivityCaptureServices } from './activityCapturePanel';
import { ApiModelSettingsPanels } from './apiModelPanels';
import { BrowserAutomationSettingsPanel } from './browserAutomationPanel';
import { HomeSettingsPanel, type DiagnosticLoggingControl } from './homeSettingsPanel';
import { MacContactsSettingsPanel } from './macContactsPanel';
import { CommandSecuritySettingsPanel } from './commandSecurityPanel';
import { PhoneControlSettingsPanel } from './phoneControlPanel';
import { CustomModelsSettingsPanel } from './customModelsPanel';
import { AccountSettingsPanel } from './accountPanel';
import { ConnectionsSettingsPanel } from './connectionsPanel';
import { HotkeySettingsPanel } from './hotkeySettingsPanel';
import type { HotkeyRecorder } from '../hotkeys/hotkeyRecorder';
import type { HotkeySystemState } from '../hotkeys/hotkeyConflicts';
import { connectionIconDataUrl, SELECTABLE_ICON_EXTENSIONS } from './connections/connectionIconEncoder';
import type { ConnectionSecretStore } from './connections/connectionsModel';
import type { AuthService } from '../auth/authService';
import { MeetingDetectionSettingsPanel } from './meetingDetectionPanel';
import { MemoriesSettingsPanel } from './memoriesPanel';
import { MemoryIntelligenceSettingsPanel } from './memoryIntelligencePanel';
import { ModelsSettingsPanel } from './modelsPanel';
import { ProactiveSuggestionsSettingsPanel } from './proactiveSuggestionsPanel';
import { ReasoningDefaultsModel, type AppearanceChainExpansionStore } from './reasoningDefaultsModel';
import { ReasoningDefaultsSettingsPanel } from './reasoningDefaultsPanel';
import type { SettingsEmit, SettingsPanelModule } from './settingsPanelKit';
import { SkillsSettingsPanel } from './skillsPanel';
import { TranscriptionHistoryPanel } from './transcriptionHistoryPanel';
import { TranscriptionSettingsPanels } from './transcriptionPanels';
import { WritingExamplesSettingsPanel } from './writingExamplesPanel';

/** The `NSAlert` confirmations the Settings tabs run before destructive actions: Cancel is the default. */
async function confirmDestructive(title: string, message: string, confirmLabel: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox({ type: 'warning', message: title, detail: message, buttons: ['Cancel', confirmLabel], defaultId: 0, cancelId: 0 });
  return response === 1;
}

const writeClipboardText = (text: string) => clipboard.writeText(text);

/** The Custom Models wizard's local pick: a folder of MLX weights, or one GGUF file. */
async function pickLocalModelPath(choosesMlxFolder: boolean): Promise<string | null> {
  const result = choosesMlxFolder
    ? await dialog.showOpenDialog({ title: 'Select MLX Model Folder', buttonLabel: 'Choose Folder', properties: ['openDirectory'] })
    : await dialog.showOpenDialog({ title: 'Select Model File', properties: ['openFile'], filters: [{ name: 'GGUF', extensions: ['gguf'] }] });
  return result.canceled ? null : result.filePaths[0] ?? null;
}

async function pickSharedFolder(): Promise<string | null> {
  const result = await dialog.showOpenDialog({ title: 'Choose Shared Folder', message: 'Choose a folder your cloud storage app already syncs.', buttonLabel: 'Choose Folder', properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0] ?? null;
}

async function pickWorkspaceFolder(): Promise<string | null> {
  const result = await dialog.showOpenDialog({ title: 'Choose Workspace Folder', properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0] ?? null;
}

/** Decodes with `nativeImage`; formats it cannot read directly (HEIC, WebP, TIFF on macOS) come through a Quick Look thumbnail, which is larger than any icon step. */
async function decodeIconImage(filePath: string): Promise<{ width: number; height: number; pngAtLongestSide(longestSide: number): Buffer | null } | null> {
  let image = nativeImage.createFromPath(filePath);
  if (image.isEmpty() && process.platform === 'darwin') {
    image = await nativeImage.createThumbnailFromPath(filePath, { width: 1024, height: 1024 }).catch(() => nativeImage.createEmpty());
  }
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  return {
    width,
    height,
    pngAtLongestSide: (longestSide) => {
      const scale = longestSide / Math.max(width, height);
      const resized = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' });
      return resized.isEmpty() ? null : resized.toPNG();
    },
  };
}

async function pickConnectionIcon(friendlyName: string): Promise<string | null> {
  const result = await dialog.showOpenDialog({ title: `Choose Icon for ${friendlyName}`, message: 'Basil shrinks the image to icon size and keeps a copy on this Mac.', properties: ['openFile'], filters: [{ name: 'Images', extensions: SELECTABLE_ICON_EXTENSIONS }] });
  const filePath = result.canceled ? null : result.filePaths[0];
  if (!filePath) return null;
  const fileBytes = await fs.promises.stat(filePath).then((stat) => stat.size).catch(() => 0);
  return connectionIconDataUrl(fileBytes, () => decodeIconImage(filePath));
}

export interface SettingsPanelsContext {
  api: BackendApiClient;
  emit: SettingsEmit;
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  openExternalUrl: (url: string) => Promise<void>;
  openWindow: (kind: string, query?: Record<string, string>) => void;
  syncTrayFlagsFromBackend: () => Promise<void>;
  activityCaptureServices: () => ActivityCaptureServices | null;
  appearance: AppearanceChainExpansionStore;
  diagnosticLogging: DiagnosticLoggingControl;
  reportProblem: (source: string) => Promise<void>;
  openProfileEditor: (request: ProfileEditorRequest, onClose: (didChange: boolean) => void) => void;
  reconciliation: { open(onClose: () => void): void; focusOrReopen(): void };
  auth: AuthService;
  connectionSecrets: ConnectionSecretStore;
  hotkeyRecorder: HotkeyRecorder;
  readHotkeySystemState: () => Promise<HotkeySystemState>;
  syncHotkeysToHelper: () => Promise<void>;
}

/** Every Settings sub-tab ported into its own module. */
export function createSettingsPanels(ctx: SettingsPanelsContext): SettingsPanelModule[] {
  const base = { api: ctx.api, emit: ctx.emit };
  const syncTray = () => void ctx.syncTrayFlagsFromBackend();
  const meetingDetection = new MeetingDetectionSettingsPanel({ ...base, forwardToNativeHelper: ctx.forwardToNativeHelper, onSettingsChanged: syncTray });
  const activityCapture = new ActivityCaptureSettingsPanel({ ...base, forwardToNativeHelper: ctx.forwardToNativeHelper, services: ctx.activityCaptureServices, onEnabledChanged: syncTray });
  const proactiveSuggestions = new ProactiveSuggestionsSettingsPanel({ ...base, onSettingsChanged: syncTray });
  const reasoning = new ReasoningDefaultsModel(ctx.api, ctx.appearance);
  const opens = (kind: string) => () => {
    ctx.openWindow(kind);
    return true;
  };
  return [
    new TranscriptionSettingsPanels({ ...base, onMeetingDetectionSettingsChanged: syncTray }),
    new MacContactsSettingsPanel(base),
    new TranscriptionHistoryPanel({ ...base, forwardToNativeHelper: ctx.forwardToNativeHelper }),
    new WritingExamplesSettingsPanel({ ...base, confirmDestructive, writeClipboardText }),
    new SkillsSettingsPanel({ ...base, reasoning, confirmDestructive, openProfileEditor: ctx.openProfileEditor, reconciliation: ctx.reconciliation }),
    new MemoryIntelligenceSettingsPanel({ ...base, openProfileEditor: ctx.openProfileEditor }),
    new CommandSecuritySettingsPanel({ ...base, confirmDestructive }),
    new PhoneControlSettingsPanel({ ...base, confirmDestructive, pickFolder: pickSharedFolder, openExternal: ctx.openExternalUrl }),
    new ModelsSettingsPanel({ ...base, confirmDestructive }),
    new MemoriesSettingsPanel(base),
    new CustomModelsSettingsPanel({ ...base, pickLocalPath: pickLocalModelPath }),
    new AccountSettingsPanel({ ...base, auth: ctx.auth, openExternal: ctx.openExternalUrl }),
    new ConnectionsSettingsPanel({ ...base, secrets: ctx.connectionSecrets, openExternal: ctx.openExternalUrl, newId: () => randomUUID().toLowerCase(), pickWorkspaceFolder, pickConnectionIcon }),
    new HotkeySettingsPanel({ ...base, recorder: ctx.hotkeyRecorder, readSystemState: ctx.readHotkeySystemState, refreshHotkeys: ctx.syncHotkeysToHelper }),
    new ApiModelSettingsPanels(base),
    new BrowserAutomationSettingsPanel(base),
    meetingDetection,
    activityCapture,
    proactiveSuggestions,
    new ReasoningDefaultsSettingsPanel({ emit: ctx.emit, model: reasoning }),
    new HomeSettingsPanel({
      ...base,
      forwardToNativeHelper: ctx.forwardToNativeHelper,
      reasoning,
      activityCapture,
      meetingDetection,
      proactiveSuggestions,
      diagnosticLogging: ctx.diagnosticLogging,
      openSetupAssistant: opens('setupAssistant'),
      openPowerUserGuide: opens('powerUserGuide'),
      reportProblem: () => ctx.reportProblem('settings_home'),
      syncTray,
    }),
  ];
}
