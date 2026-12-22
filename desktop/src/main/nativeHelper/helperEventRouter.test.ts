import { describe, expect, it, vi } from 'vitest';
import { routeHelperNotification, type HelperEventRouterDeps } from './helperEventRouter';

function makeDeps(visibleKinds: string[] = []) {
  const transcription = { handleHotkey: vi.fn(), handleCancelHotkey: vi.fn() };
  const captureCoordinator = { handleHotkey: vi.fn(async () => {}), handleEscape: vi.fn() };
  const dill = { handlePress: vi.fn(async () => {}), handleRelease: vi.fn(async () => {}), handleEscape: vi.fn() };
  const rendererInit = {
    meetings: { handleSystemAudioFailed: vi.fn() },
    onHelperPermissionsChanged: vi.fn(),
    agentTaskCaptureBundle: { coordinator: captureCoordinator },
    assistantSessions: { hotkeys: dill },
  };
  const windowManager = {
    getRecord: vi.fn((kind: string) => ({ windowId: kind, browserWindow: { isDestroyed: () => false, isVisible: () => visibleKinds.includes(kind) } })),
    applyVerb: vi.fn(),
    openOrFocus: vi.fn(),
  };
  const voiceEngine = { handleNotification: vi.fn(() => true) };
  const captureEligibility = { handleSessionEvent: vi.fn() };
  const hotkeyConsent = { handlePending: vi.fn(), handleResolved: vi.fn() };
  const deps = {
    windowManager,
    transcription,
    captureEligibility,
    rendererInit: () => rendererInit,
    voiceMode: () => ({ engine: voiceEngine }),
    hotkeyConsent,
  } as unknown as HelperEventRouterDeps;
  return { deps, transcription, captureCoordinator, dill, rendererInit, windowManager, voiceEngine, captureEligibility, hotkeyConsent };
}

const hotkey = (bindingId: string, phase: string, holdDurationMs?: number) => ({ method: 'event.hotkeys.triggered', params: { bindingId, phase, holdDurationMs } });

describe('routeHelperNotification', () => {
  it('routes push-to-talk presses and releases with the hold duration', () => {
    const t = makeDeps();
    routeHelperNotification(hotkey('transcribe_audio', 'release', 640), t.deps);
    routeHelperNotification(hotkey('agent_task', 'press', Number.NaN), t.deps);
    routeHelperNotification(hotkey('assistant_session', 'release', 300), t.deps);
    expect(t.transcription.handleHotkey).toHaveBeenCalledWith('release', 640);
    expect(t.captureCoordinator.handleHotkey).toHaveBeenCalledWith('press', 0);
    expect(t.dill.handleRelease).toHaveBeenCalledWith(300);
    expect(t.dill.handlePress).not.toHaveBeenCalled();
  });

  it('cancels every recording source on the cancel hotkey, and ignores its release', () => {
    const t = makeDeps();
    routeHelperNotification(hotkey('cancel_recording', 'release'), t.deps);
    expect(t.transcription.handleCancelHotkey).not.toHaveBeenCalled();
    routeHelperNotification(hotkey('cancel_recording', 'press'), t.deps);
    expect(t.transcription.handleCancelHotkey).toHaveBeenCalledTimes(1);
    expect(t.captureCoordinator.handleEscape).toHaveBeenCalledTimes(1);
    expect(t.dill.handleEscape).toHaveBeenCalledTimes(1);
  });

  it('toggles Basil Home and the conversation window', () => {
    const shown = makeDeps(['basilBoard']);
    routeHelperNotification(hotkey('home_board_toggle', 'press'), shown.deps);
    expect(shown.windowManager.applyVerb).toHaveBeenCalledWith('basilBoard', 'hide');
    const hidden = makeDeps();
    routeHelperNotification(hotkey('conversation_toggle', 'press'), hidden.deps);
    expect(hidden.windowManager.openOrFocus).toHaveBeenCalledWith('conversation');
  });

  it('hands the desktop shortcut-approval wait to the consent notice and drops non-string ids', () => {
    const t = makeDeps();
    routeHelperNotification({ method: 'event.hotkeys.consentPending', params: { bindingIds: ['agent_task', 7, 'cancel_recording'] } }, t.deps);
    expect(t.hotkeyConsent.handlePending).toHaveBeenCalledWith(['agent_task', 'cancel_recording']);
    routeHelperNotification({ method: 'event.hotkeys.consentPending', params: {} }, t.deps);
    expect(t.hotkeyConsent.handlePending).toHaveBeenLastCalledWith([]);
    routeHelperNotification({ method: 'event.hotkeys.consentResolved', params: { granted: true } }, t.deps);
    expect(t.hotkeyConsent.handleResolved).toHaveBeenCalledTimes(1);
    expect(t.transcription.handleCancelHotkey).not.toHaveBeenCalled();
  });

  it('routes voice, system audio, session, and permission notifications', () => {
    const t = makeDeps();
    routeHelperNotification({ method: 'voice.state', params: {} }, t.deps);
    expect(t.voiceEngine.handleNotification).toHaveBeenCalledWith('voice.state', {});
    routeHelperNotification({ method: 'audio.systemAudioFailed', params: { streamId: 4, message: 'gone' } }, t.deps);
    expect(t.rendererInit.meetings.handleSystemAudioFailed).toHaveBeenCalledWith(4, 'gone');
    routeHelperNotification({ method: 'system.sessionEvent', params: { kind: 'screenLocked' } }, t.deps);
    expect(t.captureEligibility.handleSessionEvent).toHaveBeenCalledWith('screenLocked');
    routeHelperNotification({ method: 'permissions.changed', params: { permission: 'microphone' } }, t.deps);
    expect(t.rendererInit.onHelperPermissionsChanged).toHaveBeenCalledWith('microphone');
  });
});
