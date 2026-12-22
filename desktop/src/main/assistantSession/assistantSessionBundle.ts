import fs from 'node:fs';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { MicrophoneCapture } from '../nativeHelper/microphoneCapture';
import { loadReasoningModelCatalog } from '../models/reasoningModels';
import type { SetupAssistantSessionLauncher } from '../setup/setupAssistantHost';
import type { BasilThemePayload } from '../appearance/themeCoordinator';
import type { WindowManager } from '../windows/windowManager';
import type { CaptureResult } from '../windowCapture/windowCaptureService';
import { EMPTY_SELECTION, parseTextSelection, type Frame } from './assistantSessionLogic';
import { AssistantOutputHistoryHost } from './assistantOutputHistoryHost';
import { AssistantSessionHotkeys } from './assistantSessionHotkey';
import { AssistantSessionWindowController } from './assistantSessionWindow';

export interface AssistantSessionBundleDeps {
  windowManager: WindowManager;
  api: BackendApiClient;
  microphone: MicrophoneCapture;
  /** A native helper request, after the helper has started. */
  helperRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  getTheme: () => BasilThemePayload;
  hotkeyDisplay: () => string | null;
  blueprintReveal: () => boolean;
  writeClipboard: (text: string) => void;
  openExternal: (url: string) => void;
  recordingChanged: (isRecording: boolean) => void;
  captureActiveWindow: () => Promise<CaptureResult>;
  captureRegion: () => Promise<CaptureResult>;
}

export interface AssistantSessionBundle {
  window: AssistantSessionWindowController;
  hotkeys: AssistantSessionHotkeys;
  history: AssistantOutputHistoryHost;
  setupLauncher: SetupAssistantSessionLauncher;
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Builds Dill from the helper, the microphone, and the backend. On macOS the helper reads the selection and pastes; elsewhere Dill runs without them. */
export function createAssistantSessionBundle(deps: AssistantSessionBundleDeps): AssistantSessionBundle {
  const onMac = process.platform === 'darwin';
  const helper = async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const result = await deps.helperRequest(method, params);
    return result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  };
  const detectSelection = async () => (onMac ? parseTextSelection(await helper('text.detectSelection').catch(() => null)) : EMPTY_SELECTION);
  const basilProcessId = process.pid;
  const copyOutput = async (text: string, rich: boolean) => {
    if (onMac) {
      const result = await helper('text.copyAssistantOutput', { text, rich }).catch(() => null);
      if (result?.copied === true) return;
    }
    deps.writeClipboard(text);
  };
  let history: AssistantOutputHistoryHost | null = null;

  const window = new AssistantSessionWindowController({
    windowManager: deps.windowManager,
    getTheme: deps.getTheme,
    hotkeyDisplay: deps.hotkeyDisplay,
    blueprintReveal: deps.blueprintReveal,
    openExternal: deps.openExternal,
    openHistory: (anchor: Frame | null) => history?.show(anchor),
    copyOutput,
    modelDeps: {
      api: deps.api,
      microphone: deps.microphone,
      detectSelection,
      frontmostProcessId: async () => {
        if (!onMac) return null;
        const result = await helper('apps.frontmostProcess');
        return typeof result.pid === 'number' ? result.pid : null;
      },
      activateAndAwaitFrontmost: async (pid) => onMac && (await helper('apps.activateAndAwaitFrontmost', { pid, timeoutMs: 1_500 })).activated === true,
      pasteOutput: async (text) => {
        if (onMac) await helper('text.pasteAssistantOutput', { text }).catch(() => undefined);
      },
      isProcessRunning,
      basilProcessId,
      loadModelCatalog: () => loadReasoningModelCatalog(deps.api),
      recordingChanged: deps.recordingChanged,
      historyChanged: () => history?.refresh(),
    },
  });
  history = new AssistantOutputHistoryHost({
    windowManager: deps.windowManager,
    api: deps.api,
    getTheme: deps.getTheme,
    copyOutput,
    openExternal: deps.openExternal,
    showRehydrated: (resume) => window.showRehydrated(resume),
  });

  const hotkeys = new AssistantSessionHotkeys({
    window,
    api: deps.api,
    basilProcessId,
    frontmostApp: async () => {
      if (!onMac) return { pid: null, name: null };
      const result = await helper('system.getFrontmostApp');
      return {
        pid: typeof result.pid === 'number' && result.pid > 0 ? result.pid : null,
        name: typeof result.appName === 'string' && result.appName ? result.appName : null,
      };
    },
    detectSelection,
    captureActiveWindow: deps.captureActiveWindow,
    captureRegion: deps.captureRegion,
    deleteFile: (filePath) => fs.rmSync(filePath, { force: true }),
  });

  const setupLauncher: SetupAssistantSessionLauncher = {
    showFromSetupAssistant: (request, callbacks) =>
      window.showSeeded({
        instruction: request.instruction,
        contextText: request.contextText,
        applicationName: request.applicationName,
        modelId: request.modelId,
        onSessionStarted: callbacks.onSessionStarted,
        onSessionTerminal: callbacks.onSessionTerminal,
      }),
  };

  return { window, hotkeys, history, setupLauncher };
}
