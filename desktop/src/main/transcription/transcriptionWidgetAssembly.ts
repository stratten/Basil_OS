import { clipboard, shell } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';
import { normalizeModelPickerItems } from '../bridge/bridgeRouter';
import type { HostWebSocketClient } from '../backend/hostWebSocket';
import type { MicrophoneCapture } from '../nativeHelper/microphoneCapture';
import { modelPickerPopoverSize } from './modelPickerMenu';
import type { NativeHelperClient } from '../nativeHelper/nativeHelperClient';
import type { TransientPopoverHost } from '../windows/popoverHost';
import type { RendererInitCoordinator } from '../bridge/rendererInitCoordinator';
import { TranscriptionWidgetHost } from './transcriptionWidgetHost';
import type { WindowManager } from '../windows/windowManager';

export interface TranscriptionWidgetAssemblyDeps {
  api: BackendApiClient;
  windowManager: WindowManager;
  socket: HostWebSocketClient;
  microphone: MicrophoneCapture;
  helper: NativeHelperClient;
  popoverHost: TransientPopoverHost;
  rendererInit: () => RendererInitCoordinator | null;
  onRecordingChanged: (isRecording: boolean) => void;
}

/** Builds the transcription widget host with its model menu and error popovers. */
export function createTranscriptionWidgetHost(deps: TranscriptionWidgetAssemblyDeps): TranscriptionWidgetHost {
  const { api, popoverHost } = deps;
  const rendererInit = deps.rendererInit;
  return new TranscriptionWidgetHost({
    getJson: (routePath, timeoutMs) => api.getJson(routePath, timeoutMs),
    postJson: (routePath, body, timeoutMs) => api.postJson(routePath, body, timeoutMs),
    patchTranscriptionSettings: (body) => api.requestJson('PATCH', '/settings/transcription', body),
    windowManager: deps.windowManager,
    socket: deps.socket,
    capture: deps.microphone,
    frontmostApp: async () => {
      const result = (await deps.helper.request('system.getFrontmostApp', {})) as { appName?: unknown; windowTitle?: unknown };
      return {
        appName: typeof result?.appName === 'string' ? result.appName : '',
        windowTitle: typeof result?.windowTitle === 'string' ? result.windowTitle : '',
      };
    },
    getTheme: () => rendererInit()!.getTheme(),
    getHotkeyBinding: () => rendererInit()?.transcriptionHotkeyBinding() ?? null,
    showModelMenu: (_windowId, anchor, options, selectedModelId, onSelect) => {
      const models = normalizeModelPickerItems(options);
      if (models.length === 0) return;
      const theme = rendererInit()?.getTheme();
      popoverHost.open(
        anchor,
        {
          kind: 'modelPicker',
          data: { models, ...(selectedModelId ? { selectedModelId } : {}), categoryOrder: ['api', 'local'], theme, fonts: rendererInit()?.getFonts() },
          size: modelPickerPopoverSize(models.length),
          preferredEdge: 'above',
          ...(theme ? { backgroundColor: theme.backgroundPrimary } : {}),
        },
        (result) => {
          if (result.action === 'selectModel' && typeof result.modelId === 'string') onSelect(result.modelId);
        },
      );
    },
    showErrorPopover: (_windowId, anchor, message) => {
      const theme = rendererInit()?.getTheme();
      popoverHost.open(
        anchor,
        {
          kind: 'transcriptionError',
          data: { errorMessage: message, theme, fonts: rendererInit()?.getFonts() },
          size: { width: 240, height: 96 },
          preferredEdge: 'below',
          ...(theme ? { backgroundColor: theme.backgroundPrimary } : {}),
        },
        () => {},
      );
    },
    writeClipboard: (text) => clipboard.writeText(text),
    openMicrophoneSettings: () => {
      void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
    },
    onRecordingChanged: (isRecording) => {
      rendererInit()?.setRecordingOwner('transcription', isRecording);
      rendererInit()?.setCancelRecordingSourceActive('transcription', isRecording);
      deps.onRecordingChanged(isRecording);
    },
  });
}
