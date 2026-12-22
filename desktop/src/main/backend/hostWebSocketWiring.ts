import { BASIL_BUNDLE_IDENTIFIER } from '../appIdentity';
import type { BackendApiClient } from './backendApiClient';
import { openExternalUrl } from '../bridge/openPolicy';
import type { BackendSupervisor } from './backendSupervisor';
import type { ConnectionTokenEntryCoordinator } from '../auth/connectionTokenEntry';
import { HostWebSocketClient } from './hostWebSocket';
import type { HostSecretResponder } from '../auth/hostSecrets';
import type { ModelDownloadHost } from '../models/modelDownloadHost';
import type { RendererInitCoordinator } from '../bridge/rendererInitCoordinator';
import type { BackendAppearanceSettings } from '../appearance/themeCoordinator';
import type { TranscriptionWidgetHost } from '../transcription/transcriptionWidgetHost';
import type { CaptureEligibilityMonitor } from '../windowCapture/captureRequestResponder';
import type { WindowManager } from '../windows/windowManager';

export interface HostWebSocketWiringDeps {
  backend: BackendSupervisor;
  api: BackendApiClient;
  secrets: HostSecretResponder;
  connectionTokens: ConnectionTokenEntryCoordinator;
  windowManager: WindowManager;
  helperRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  handleCaptureRequest: (json: Record<string, unknown>) => Promise<void>;
  captureEligibility: CaptureEligibilityMonitor;
  rendererInit: () => RendererInitCoordinator | null;
  modelDownloads: () => ModelDownloadHost | null;
  transcription: () => TranscriptionWidgetHost | null;
  onConnected: () => void;
}

/** Builds the host WebSocket client that carries backend events, secret requests, and native commands. */
export function createHostWebSocket(deps: HostWebSocketWiringDeps): HostWebSocketClient {
  const rendererInit = deps.rendererInit;
  return new HostWebSocketClient({
    getPort: () => deps.backend.getPort(),
    getHostToken: () => deps.backend.getHostToken(),
    secrets: deps.secrets,
    connectionTokens: deps.connectionTokens,
    postResult: async (routePath, body) => {
      await deps.api.postJson(routePath, body, 10_000);
    },
    probeAudioActivity: async (excludedBundleIds) => {
      const result = (await deps.helperRequest('meeting.probeAudioActivity', { excludedBundleIds, ownBundleIdentifier: BASIL_BUNDLE_IDENTIFIER })) as Record<string, unknown>;
      // A recording waiting for its call's app binds to it before the backend sees this probe, so the backend's end events for that app already find the recording bound.
      const apps = Array.isArray(result?.active_meeting_apps) ? (result.active_meeting_apps as Array<Record<string, unknown>>) : [];
      rendererInit()?.meetings.adoptCallAppFromProbe(apps.map((entry) => entry.bundle_id).filter((id): id is string => typeof id === 'string'));
      return result;
    },
    joinableCalendarEvents: async (windowStart, windowEnd) => (await deps.helperRequest('meeting.joinableCalendarEvents', { windowStart, windowEnd })) as Record<string, unknown>,
    handleCaptureRequest: deps.handleCaptureRequest,
    canAcceptAgentTask: () => rendererInit()?.canAcceptAgentTask() ?? true,
    widgetState: () => rendererInit()?.agentTaskWidgetState() ?? { canAcceptAgentTask: true, isProcessing: false, hasCompletedResult: false, rootTaskId: null },
    runNativeCommand: (command) => {
      if (command.verb === 'open_settings') {
        deps.windowManager.openOrFocus('settings', command.params.tab ? { tab: command.params.tab } : undefined);
      } else {
        rendererInit()?.agentTasks.showExistingAgentTask(command.params.task_id);
      }
    },
    openExternalUrl: (url) => {
      void openExternalUrl(url);
    },
    onAppearanceUpdated: (appearanceSettings) => {
      rendererInit()?.applyBackendAppearancePayload(appearanceSettings as BackendAppearanceSettings);
    },
    onActivityCaptureUpdated: () => {
      void rendererInit()?.refreshActivityCaptureState();
      void deps.captureEligibility.ensureDefaultsLoaded();
    },
    onEvent: (eventType, json) => {
      if (eventType === 'model_download_activity') {
        deps.modelDownloads()?.wake();
        return;
      }
      rendererInit()?.handleBackendEvent(eventType, json);
    },
    onTranscriptionEvent: (event, json) => {
      deps.transcription()?.handleBackendEvent(event, json);
      rendererInit()?.handleTranscriptionEvent(event, json);
    },
    onConnected: () => deps.onConnected(),
  });
}
