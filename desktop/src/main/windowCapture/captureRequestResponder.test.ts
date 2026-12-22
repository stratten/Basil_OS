import { describe, expect, it, vi } from 'vitest';
import { CaptureEligibilityMonitor, captureResponseFields, handleCaptureRequest, type CaptureRequestResponderDeps, type SessionStateSnapshot } from './captureRequestResponder';
import { captureFailure, captureSuccess } from './windowCaptureService';

const awake: SessionStateSnapshot = { screenLocked: false, screensaverActive: false, displayAsleep: false, idleSeconds: 1 };

describe('CaptureEligibilityMonitor', () => {
  it('reports lock, display sleep, post-wake grace, and idle in order', () => {
    let now = 0;
    const monitor = new CaptureEligibilityMonitor(async () => null, () => now);
    monitor.handleSessionEvent('screenLocked');
    expect(monitor.currentIneligibilityReason(null)).toBe('session_locked');
    monitor.handleSessionEvent('displaySleep');
    expect(monitor.currentIneligibilityReason(null)).toBe('session_locked');
    monitor.handleSessionEvent('screenUnlocked');
    expect(monitor.currentIneligibilityReason(null)).toBe('display_asleep');
    now = 1_000;
    monitor.handleSessionEvent('displayWake');
    expect(monitor.currentIneligibilityReason(awake)).toBe('post_wake_grace');
    now = 6_001;
    expect(monitor.currentIneligibilityReason(awake)).toBeNull();
    expect(monitor.currentIneligibilityReason({ ...awake, idleSeconds: 120 })).toBe('idle');
    monitor.applySettings(0, 0);
    expect(monitor.currentIneligibilityReason({ ...awake, idleSeconds: 10_000 })).toBeNull();
  });

  it('lets the live snapshot correct a missed notification', () => {
    let now = 10_000;
    const monitor = new CaptureEligibilityMonitor(async () => null, () => now);
    expect(monitor.currentIneligibilityReason({ ...awake, screenLocked: true })).toBe('session_locked');
    now = 20_000;
    expect(monitor.currentIneligibilityReason(awake)).toBe('post_wake_grace');
  });

  it('awaits the first settings load and refreshes later loads in the background', async () => {
    const fetchSettings = vi.fn(async () => ({ idleThresholdSeconds: 30, postWakeGraceSeconds: 2 }));
    const monitor = new CaptureEligibilityMonitor(fetchSettings);
    await monitor.ensureDefaultsLoaded();
    expect(monitor.idleThresholdSeconds).toBe(30);
    await monitor.ensureDefaultsLoaded();
    expect(fetchSettings).toHaveBeenCalledTimes(2);
  });
});

describe('handleCaptureRequest', () => {
  const makeDeps = (over: Partial<CaptureRequestResponderDeps> = {}) => {
    const posted: Record<string, unknown>[] = [];
    const deps: CaptureRequestResponderDeps = {
      differenceHash: () => null,
      openScreenRecordingSettings: () => {},
      now: () => 42,
      eligibility: new CaptureEligibilityMonitor(async () => null),
      sessionState: async () => awake,
      onScreenWindows: async () => [],
      postCaptureResponse: async (body) => {
        posted.push(body);
      },
      captureActiveWindow: vi.fn(async () => captureSuccess('/tmp/c.png', 'Safari', 'Docs', 'com.apple.Safari', 'ffff')),
      ...over,
    };
    return { deps, posted };
  };

  it('ignores a request without an id', async () => {
    const { deps, posted } = makeDeps();
    await handleCaptureRequest({}, deps);
    expect(posted).toEqual([]);
  });

  it('posts the eligibility skip for automatic captures without capturing', async () => {
    const { deps, posted } = makeDeps({ sessionState: async () => ({ ...awake, displayAsleep: true }) });
    await handleCaptureRequest({ request_id: 'r1', capture_reason: 'automatic activity capture' }, deps);
    expect(deps.captureActiveWindow).not.toHaveBeenCalled();
    expect(posted).toEqual([{ request_id: 'r1', timestamp: 42, success: false, policy_skipped: true, policy_reason: 'display_asleep', image_path: null, app_name: 'Unknown', window_title: '', bundle_id: null, capture_method: 'swift_window_eligibility_gate', has_image: false }]);
  });

  it('passes normalized exclusions and posts a success', async () => {
    const { deps, posted } = makeDeps();
    await handleCaptureRequest({ request_id: 'r2', capture_reason: 'automatic activity capture', capture_policy: { excluded_bundle_ids: ['com.x.App.helper'] } }, deps);
    expect([...(vi.mocked(deps.captureActiveWindow!).mock.calls[0][0])]).toEqual(['com.x.App']);
    expect(posted[0]).toEqual({ request_id: 'r2', timestamp: 42, success: true, image_path: '/tmp/c.png', app_name: 'Safari', window_title: 'Docs', bundle_id: 'com.apple.Safari', perceptual_hash: 'ffff', capture_method: 'swift_window_service', has_image: true });
  });

  it('reports a browser target that is not on screen', async () => {
    const { deps, posted } = makeDeps();
    await handleCaptureRequest({ request_id: 'r3', window_target: { owner_name: 'Google Chrome', bounds: { x: 0, y: 0, width: 10, height: 10 }, title: 'Run' } }, deps);
    expect(deps.captureActiveWindow).not.toHaveBeenCalled();
    expect(posted[0]).toMatchObject({ success: false, app_name: 'Google Chrome', window_title: 'Run', capture_method: 'swift_window_service_failed', error: 'The Basil automation window was not found on screen. It may be minimized or on another Space.' });
  });

  it('fills Unknown for empty failure names', () => {
    expect(captureResponseFields(captureFailure('', '', 'boom'))).toEqual({ success: false, image_path: null, app_name: 'Unknown', window_title: 'Unknown', capture_method: 'swift_window_service_failed', has_image: false, error: 'boom' });
  });
});
