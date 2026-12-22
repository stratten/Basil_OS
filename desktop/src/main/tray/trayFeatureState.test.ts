import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import type { TrayMenuFlags } from './trayController';
import type { TrayState } from './trayManager';
import { bottomDot, ensureFeatureRunning, middleDot, TrayFeatureState } from './trayFeatureState';

type Call = { method: string; path: string; body?: unknown };

function fakeApi(routes: Record<string, (call: Call) => unknown>): { api: BackendApiClient; calls: Call[] } {
  const calls: Call[] = [];
  const handle = async (method: string, path: string, body?: unknown) => {
    const call = { method, path, body };
    calls.push(call);
    const route = routes[`${method} ${path}`];
    if (!route) throw new BackendHttpError(404, method, path, '{"detail":"Not Found"}');
    return route(call);
  };
  const api = {
    getJson: (path: string) => handle('GET', path),
    putJson: (path: string, body: unknown) => handle('PUT', path, body),
    postJson: (path: string, body?: unknown) => handle('POST', path, body),
  } as unknown as BackendApiClient;
  return { api, calls };
}

function makeState(routes: Record<string, (call: Call) => unknown>) {
  const { api, calls } = fakeApi(routes);
  const flags: Partial<TrayMenuFlags> = {};
  const dots: Partial<TrayState> = {};
  const logs: string[] = [];
  const state = new TrayFeatureState({
    api,
    updateFlags: (patch) => Object.assign(flags, patch),
    updateTrayState: (patch) => Object.assign(dots, patch),
    log: (message) => logs.push(message),
    pause: async () => {},
  });
  return { state, calls, flags, dots, logs };
}

describe('tray dots', () => {
  it('matches the Swift status icon rules', () => {
    expect(middleDot(true)).toBe('G');
    expect(middleDot(false)).toBe('N');
    expect(bottomDot(true, true)).toBe('G');
    expect(bottomDot(true, false)).toBe('Y');
    expect(bottomDot(false, false)).toBe('N');
  });
});

describe('TrayFeatureState', () => {
  it('reads visibility from settings and the check state from run status', async () => {
    const { state, flags, dots } = makeState({
      'GET /settings/voice-listener/settings': () => ({ voice_listener_enabled: true }),
      'GET /settings/activity-capture': () => ({ settings: { enabled: true } }),
      'GET /activity-capture/status': () => ({ enabled: false, frequency_minutes: 1 }),
      'GET /ambient-suggestions/status': () => ({ enabled: true, is_running: false }),
      'GET /meeting-detection/status': () => ({ enabled: true, is_running: true }),
    });
    await state.refreshAll();
    expect(flags).toEqual({
      voiceListenerEnabled: true,
      activityCaptureVisible: true,
      activityCaptureActive: false,
      ambientSuggestionsVisible: true,
      meetingDetectionVisible: true,
      meetingDetectionActive: true,
    });
    expect(dots).toEqual({ middle: 'G', bottom: 'Y' });
  });

  it('keeps the current state when a refresh fails', async () => {
    const { state, flags, logs } = makeState({});
    await state.refreshAll();
    expect(flags).toEqual({});
    expect(logs.length).toBe(4);
  });

  it('toggles the voice listener through the backend and shows its answer', async () => {
    const { state, calls, flags, dots } = makeState({
      'PUT /settings/voice-listener/settings': () => ({ voice_listener_enabled: true }),
    });
    await state.toggleVoiceListener();
    expect(calls).toEqual([{ method: 'PUT', path: '/settings/voice-listener/settings', body: { voice_listener_enabled: true } }]);
    expect(flags.voiceListenerEnabled).toBe(true);
    expect(dots.middle).toBe('G');
  });

  it('leaves the voice listener unchanged when saving fails', async () => {
    const { state, flags } = makeState({});
    await state.toggleVoiceListener();
    expect(flags.voiceListenerEnabled).toBe(false);
  });

  it('toggles activity capture and only flips state on success', async () => {
    const ok = makeState({ 'POST /activity-capture/toggle': () => ({}) });
    await ok.state.toggleActivityCapture();
    expect(ok.flags.activityCaptureActive).toBe(true);
    expect(ok.dots.bottom).toBe('G');
    const failed = makeState({});
    await failed.state.toggleActivityCapture();
    expect(failed.flags.activityCaptureActive).toBe(false);
  });

  it('starts or stops meeting detection, then re-reads its status', async () => {
    const { state, calls, flags } = makeState({
      'POST /meeting-detection/stop': () => ({}),
      'GET /meeting-detection/status': () => ({ enabled: true, is_running: false }),
    });
    await state.toggleMeetingDetection(true);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /meeting-detection/stop', 'GET /meeting-detection/status']);
    expect(flags.meetingDetectionActive).toBe(false);
  });

  it('autostarts only features set to start at launch', async () => {
    let meetingRunning = false;
    const { state, calls } = makeState({
      'GET /settings/meeting-detection': () => ({ settings: { enabled: true, start_at_startup: true } }),
      'GET /meeting-detection/status': () => ({ enabled: true, is_running: meetingRunning }),
      'POST /meeting-detection/start': () => {
        meetingRunning = true;
        return {};
      },
      'GET /settings/activity-capture': () => ({ settings: { enabled: true, start_at_startup: false } }),
      'GET /activity-capture/status': () => ({ enabled: false, frequency_minutes: 1 }),
    });
    await state.autostartAtLaunch();
    const posts = calls.filter((call) => call.method === 'POST').map((call) => call.path);
    expect(posts).toEqual(['/meeting-detection/start']);
  });

  it('treats a running Activity Capture scheduler, which the status route reports as enabled, as running', async () => {
    const { state, flags, dots } = makeState({
      'GET /settings/activity-capture': () => ({ settings: { enabled: true } }),
      'GET /activity-capture/status': () => ({ enabled: true, frequency_minutes: 1, pending_captures_count: 0 }),
    });
    await state.refreshActivityCapture();
    expect(flags.activityCaptureActive).toBe(true);
    expect(dots.bottom).toBe('G');
  });

  it('autostarts Activity Capture once and stops asking when the status route reports it enabled', async () => {
    let started = false;
    const { state, calls, logs } = makeState({
      'GET /settings/meeting-detection': () => ({ settings: { enabled: false } }),
      'GET /settings/activity-capture': () => ({ settings: { enabled: true, start_at_startup: true } }),
      'GET /activity-capture/status': () => ({ enabled: started, frequency_minutes: 1 }),
      'POST /activity-capture/capture/start': () => {
        started = true;
        return {};
      },
    });
    await state.autostartAtLaunch();
    const starts = calls.filter((call) => call.method === 'POST' && call.path === '/activity-capture/capture/start');
    expect(starts).toHaveLength(1);
    expect(logs.filter((line) => line.includes('did not report running'))).toEqual([]);
  });
});

describe('ensureFeatureRunning', () => {
  it('retries until the feature reports running', async () => {
    let starts = 0;
    const pauses: number[] = [];
    const outcome = await ensureFeatureRunning({
      name: 'Test',
      shouldRun: async () => true,
      isRunning: async () => starts >= 3,
      start: async () => {
        starts += 1;
        if (starts === 1) throw new Error('not ready');
      },
      pause: async (seconds) => void pauses.push(seconds),
    });
    expect(outcome).toBe('running');
    expect(starts).toBe(3);
    expect(pauses).toEqual([2, 5]);
  });

  it('gives up after the last retry delay', async () => {
    const pauses: number[] = [];
    const outcome = await ensureFeatureRunning({
      name: 'Test',
      shouldRun: async () => true,
      isRunning: async () => false,
      start: async () => {},
      retryDelays: [1, 1],
      pause: async (seconds) => void pauses.push(seconds),
    });
    expect(outcome).toBe('gaveUp');
    expect(pauses).toEqual([1, 1]);
  });

  it('stops when the feature is no longer wanted or the app is quitting', async () => {
    expect(await ensureFeatureRunning({ name: 'Test', shouldRun: async () => false, isRunning: async () => false, start: async () => {} })).toBe('notWanted');
    expect(await ensureFeatureRunning({ name: 'Test', shouldRun: async () => true, isRunning: async () => false, start: async () => {}, shouldStop: () => true })).toBe('stopped');
  });
});
