import fs from 'node:fs';
import type { BackendApiClient } from '../backend/backendApiClient';
import { writePastedImageDataUrls } from '../agentTaskResult/agentTaskHost';
import type { MicrophoneCapture, RecordingOwnerRegistry } from '../nativeHelper/microphoneCapture';
import type { RendererInitCoordinator } from '../bridge/rendererInitCoordinator';
import { hotkeyDisplayString } from '../transcription/transcriptionText';
import type { WindowManager } from '../windows/windowManager';
import { AgentTaskCaptureCoordinator } from './agentTaskCaptureCoordinator';
import type { AgentTaskCaptureModelDeps, CaptureModality } from './agentTaskCaptureModel';
import { AgentTaskCaptureWindow } from './agentTaskCaptureWindow';
import { AgentTaskFollowUpCaptures } from './agentTaskFollowUpCapture';

export interface AgentTaskCaptureAssemblyDeps {
  windowManager: WindowManager;
  api: BackendApiClient;
  recordingOwners: RecordingOwnerRegistry;
  newMicrophone: () => MicrophoneCapture;
  rendererInit: () => RendererInitCoordinator | null;
  sendSocketMessage: (message: Record<string, unknown>) => void;
  getPort: () => number;
  beep: () => void;
}

/** Builds the Paprika capture widget, the inline follow-up captures, and the coordinator that routes hotkeys between them. */
export function createAgentTaskCaptureBundle(deps: AgentTaskCaptureAssemblyDeps) {
  const { windowManager, api, recordingOwners } = deps;
  const rendererInit = deps.rendererInit;
  let cachedCaptureModality: CaptureModality | null = null;
  const refreshCaptureModality = async (): Promise<CaptureModality> => {
    try {
      const res = await api.getJson<{ settings?: Record<string, unknown> }>('/settings/agent-task');
      cachedCaptureModality = String(res?.settings?.default_input_modality ?? '').toLowerCase() === 'text' ? 'text' : 'voice';
    } catch {
      cachedCaptureModality = cachedCaptureModality ?? 'voice';
    }
    return cachedCaptureModality;
  };
  let coordinator: AgentTaskCaptureCoordinator | null = null;
  const captureModelDeps = (): AgentTaskCaptureModelDeps => ({
    api,
    microphone: deps.newMicrophone(),
    blockingOwners: () => recordingOwners.activeOwners(),
    pathExists: (filePath) => fs.existsSync(filePath),
    recordingStateChanged: () => setImmediate(() => coordinator?.refreshEscape()),
    provisionalFailed: (failure) => rendererInit()?.agentTasks.broadcastProvisionalFailure({ ...failure }),
  });
  const window = new AgentTaskCaptureWindow({
    windowManager,
    modelDeps: captureModelDeps,
    // `getCachedAgentTaskSettings()`: the last known default, refreshed in the background.
    defaultModality: async () => {
      if (cachedCaptureModality) {
        void refreshCaptureModality();
        return cachedCaptureModality;
      }
      return refreshCaptureModality();
    },
    installNewAgent: (request) => rendererInit()?.agentTasks.installNewAgent(request),
    showStandaloneHistory: (anchorFrame) => rendererInit()?.agentTasks.showStandaloneHistory(anchorFrame ? { anchorFrame } : {}),
    sendSocketMessage: (message) => deps.sendSocketMessage(message),
    writePastedImages: (dataUrls) => writePastedImageDataUrls(dataUrls, 'capture_paste'),
    hotkeyDisplay: () => hotkeyDisplayString(rendererInit()?.hotkeyBinding('agent_task')),
    getTheme: () => rendererInit()!.getTheme(),
    getFonts: () => rendererInit()!.getFonts(),
    getTextScale: () => rendererInit()?.getTextScale() ?? 1,
    getPort: () => deps.getPort(),
    beep: () => deps.beep(),
  });
  const followUps = new AgentTaskFollowUpCaptures({
    windowManager,
    modelDeps: captureModelDeps,
    showCaptureWidget: (preGeneratedAgentTaskId) => void window.show(preGeneratedAgentTaskId),
  });
  coordinator = new AgentTaskCaptureCoordinator({
    captureWindow: window,
    followUps,
    blockingOwners: () => recordingOwners.activeOwners(),
    canAcceptAgentTask: () => rendererInit()?.canAcceptAgentTask() ?? true,
    postJson: (routePath, body, timeoutMs) => api.postJson(routePath, body, timeoutMs),
    getJson: (routePath, timeoutMs) => api.getJson(routePath, timeoutMs),
    isDoublePressBinding: () => rendererInit()?.hotkeyBinding('agent_task')?.is_double_press === true,
    setEscapeActive: (active) => rendererInit()?.setCancelRecordingSourceActive('agentTask', active),
  });
  return { window, followUps, coordinator };
}
