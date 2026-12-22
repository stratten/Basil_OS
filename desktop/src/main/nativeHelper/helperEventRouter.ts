import type { RendererInitCoordinator } from '../bridge/rendererInitCoordinator';
import type { HotkeyConsentNotice } from '../hotkeys/hotkeyConsentNotice';
import type { TranscriptionWidgetHost } from '../transcription/transcriptionWidgetHost';
import type { VoiceModeBundle } from '../voiceMode/voiceModeAssembly';
import type { CaptureEligibilityMonitor, SessionEventKind } from '../windowCapture/captureRequestResponder';
import type { WindowManager } from '../windows/windowManager';

export interface HelperNotification {
  method?: string;
  params?: Record<string, unknown>;
}

export interface HelperEventRouterDeps {
  windowManager: WindowManager;
  transcription: TranscriptionWidgetHost;
  captureEligibility: CaptureEligibilityMonitor;
  rendererInit: () => RendererInitCoordinator | null;
  voiceMode: () => VoiceModeBundle | null;
  /** Points the person at the Linux desktop's shortcut-approval dialog while the helper waits on it. */
  hotkeyConsent: HotkeyConsentNotice;
}

const holdDuration = (params: Record<string, unknown> | undefined): number => {
  const value = Number(params?.holdDurationMs ?? 0);
  return Number.isFinite(value) ? value : 0;
};

/** Shows a window, or hides it when it is already on screen, as the home and conversation toggle hotkeys do. */
function toggleWindow(windowManager: WindowManager, kind: string): void {
  const existing = windowManager.getRecord(kind);
  if (existing && !existing.browserWindow.isDestroyed() && existing.browserWindow.isVisible()) windowManager.applyVerb(existing.windowId, 'hide');
  else windowManager.openOrFocus(kind);
}

/** Routes one native helper notification to the feature that owns it. */
export function routeHelperNotification(notification: HelperNotification, deps: HelperEventRouterDeps): void {
  const { method, params } = notification;
  const rendererInit = deps.rendererInit();
  if (method?.startsWith('voice.') && deps.voiceMode()?.engine.handleNotification(method, params)) return;
  if (method === 'audio.systemAudioFailed') {
    const streamId = Number(params?.streamId);
    const message = params?.message;
    if (Number.isFinite(streamId) && typeof message === 'string') rendererInit?.meetings.handleSystemAudioFailed(streamId, message);
    return;
  }
  if (method === 'system.sessionEvent') {
    const kind = params?.kind;
    if (typeof kind === 'string') deps.captureEligibility.handleSessionEvent(kind as SessionEventKind);
    return;
  }
  if (method === 'permissions.changed') {
    const permission = params?.permission;
    if (typeof permission === 'string') rendererInit?.onHelperPermissionsChanged(permission);
    return;
  }
  if (method === 'event.hotkeys.consentPending') {
    const ids = params?.bindingIds;
    deps.hotkeyConsent.handlePending(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
    return;
  }
  if (method === 'event.hotkeys.consentResolved') {
    deps.hotkeyConsent.handleResolved();
    return;
  }
  if (method !== 'event.hotkeys.triggered') return;
  const bindingId = String(params?.bindingId ?? '');
  const phase = params?.phase;
  if (phase === 'press' || phase === 'release') {
    if (bindingId === 'transcribe_audio') {
      deps.transcription.handleHotkey(phase, holdDuration(params));
      return;
    }
    if (bindingId === 'agent_task') {
      void rendererInit?.agentTaskCaptureBundle?.coordinator.handleHotkey(phase, holdDuration(params));
      return;
    }
    if (bindingId === 'assistant_session') {
      const dill = rendererInit?.assistantSessions?.hotkeys;
      if (phase === 'press') void dill?.handlePress();
      else void dill?.handleRelease(holdDuration(params));
      return;
    }
  }
  if (phase !== 'press') return;
  if (bindingId === 'cancel_recording') {
    deps.transcription.handleCancelHotkey();
    rendererInit?.agentTaskCaptureBundle?.coordinator.handleEscape();
    rendererInit?.assistantSessions?.hotkeys.handleEscape();
  } else if (bindingId === 'home_board_toggle') {
    toggleWindow(deps.windowManager, 'basilBoard');
  } else if (bindingId === 'conversation_toggle') {
    toggleWindow(deps.windowManager, 'conversation');
  }
}
