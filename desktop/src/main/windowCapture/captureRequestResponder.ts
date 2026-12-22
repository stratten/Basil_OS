import {
  automaticCaptureExcludedBundleIds,
  browserWindowCaptureTarget,
  captureActiveWindow,
  captureBrowserWindow,
  type BrowserWindowCandidate,
  type CaptureResult,
  type WindowCaptureDeps,
} from './windowCaptureService';

/** Live lock, screensaver, display, and idle state from the native helper's `system.sessionState`. */
export interface SessionStateSnapshot {
  screenLocked: boolean;
  screensaverActive: boolean;
  displayAsleep: boolean;
  idleSeconds: number;
}

export type SessionEventKind = 'screenLocked' | 'screenUnlocked' | 'screensaverStarted' | 'screensaverStopped' | 'displaySleep' | 'displayWake';

/** `CaptureEligibilityMonitor`. Notification flags come from `system.sessionEvent`; the live helper snapshot also counts, so a missed notification cannot leave a stale flag either way. */
export class CaptureEligibilityMonitor {
  idleThresholdSeconds = 120;
  postWakeGraceSeconds = 5;
  private screenLocked = false;
  private screensaverActive = false;
  private displayAsleep = false;
  private lastWakeOrUnlock: number | null = null;
  private hasFetchedDefaults = false;

  constructor(
    private readonly fetchSettings: () => Promise<{ idleThresholdSeconds: number; postWakeGraceSeconds: number } | null>,
    private readonly now: () => number = Date.now,
  ) {}

  applySettings(idleThresholdSeconds: number, postWakeGraceSeconds: number): void {
    this.idleThresholdSeconds = Math.max(idleThresholdSeconds, 0);
    this.postWakeGraceSeconds = Math.max(postWakeGraceSeconds, 0);
  }

  /** The Swift Settings view model pushes saved values into the monitor; here the Settings page saves straight to the backend, so the values are refetched in the background after the first load. */
  async ensureDefaultsLoaded(): Promise<void> {
    const first = !this.hasFetchedDefaults;
    this.hasFetchedDefaults = true;
    const load = this.fetchSettings()
      .then((settings) => {
        if (settings) this.applySettings(settings.idleThresholdSeconds, settings.postWakeGraceSeconds);
      })
      .catch(() => undefined);
    if (first) await load;
  }

  handleSessionEvent(kind: SessionEventKind): void {
    switch (kind) {
      case 'screenLocked':
        this.screenLocked = true;
        break;
      case 'screenUnlocked':
        this.screenLocked = false;
        this.lastWakeOrUnlock = this.now();
        break;
      case 'screensaverStarted':
        this.screensaverActive = true;
        break;
      case 'screensaverStopped':
        this.screensaverActive = false;
        this.lastWakeOrUnlock = this.now();
        break;
      case 'displaySleep':
        this.displayAsleep = true;
        break;
      case 'displayWake':
        this.displayAsleep = false;
        this.lastWakeOrUnlock = this.now();
        break;
    }
  }

  currentIneligibilityReason(live: SessionStateSnapshot | null): string | null {
    if (live) {
      if (this.screenLocked && !live.screenLocked) this.handleSessionEvent('screenUnlocked');
      if (this.screensaverActive && !live.screensaverActive) this.handleSessionEvent('screensaverStopped');
      if (this.displayAsleep && !live.displayAsleep) this.handleSessionEvent('displayWake');
      if (live.screenLocked) this.screenLocked = true;
      if (live.screensaverActive) this.screensaverActive = true;
      if (live.displayAsleep) this.displayAsleep = true;
    }
    if (this.screenLocked || this.screensaverActive) return 'session_locked';
    if (this.displayAsleep) return 'display_asleep';
    if (this.lastWakeOrUnlock !== null && (this.now() - this.lastWakeOrUnlock) / 1000 < this.postWakeGraceSeconds) return 'post_wake_grace';
    if (live && this.idleThresholdSeconds > 0 && live.idleSeconds >= this.idleThresholdSeconds) return 'idle';
    return null;
  }
}

export interface CaptureRequestResponderDeps extends WindowCaptureDeps {
  eligibility: CaptureEligibilityMonitor;
  sessionState: () => Promise<SessionStateSnapshot | null>;
  onScreenWindows: () => Promise<BrowserWindowCandidate[]>;
  postCaptureResponse: (body: Record<string, unknown>) => Promise<void>;
  captureActiveWindow?: (excluded: Set<string>) => Promise<CaptureResult>;
}

/** `WebSocketService.handleCaptureRequest`: the backend asks for the frontmost window, or one named browser window, and receives the image path at `/capture/capture-response`. */
export async function handleCaptureRequest(json: Record<string, unknown>, deps: CaptureRequestResponderDeps): Promise<void> {
  const requestId = json.request_id;
  if (typeof requestId !== 'string') return;
  const now = deps.now ?? Date.now;
  const captureReason = typeof json.capture_reason === 'string' ? json.capture_reason : '';
  const policy = json.capture_policy as Record<string, unknown> | undefined;
  const rawExcluded = Array.isArray(policy?.excluded_bundle_ids) ? (policy?.excluded_bundle_ids as unknown[]) : [];
  const excluded = automaticCaptureExcludedBundleIds(captureReason, rawExcluded);

  if (captureReason === 'automatic activity capture') {
    await deps.eligibility.ensureDefaultsLoaded();
    const reason = deps.eligibility.currentIneligibilityReason(await deps.sessionState().catch(() => null));
    if (reason) {
      await deps.postCaptureResponse({
        request_id: requestId,
        timestamp: now(),
        success: false,
        policy_skipped: true,
        policy_reason: reason,
        image_path: null,
        app_name: 'Unknown',
        window_title: '',
        bundle_id: null,
        capture_method: 'swift_window_eligibility_gate',
        has_image: false,
      });
      return;
    }
  }

  const browserTarget = browserWindowCaptureTarget(json.window_target);
  const result = browserTarget
    ? await captureBrowserWindow(browserTarget, await deps.onScreenWindows().catch(() => []), deps)
    : await (deps.captureActiveWindow ?? ((ids) => captureActiveWindow(ids, deps)))(excluded);

  await deps.postCaptureResponse({ request_id: requestId, timestamp: now(), ...captureResponseFields(result) });
}

/** The response fields Swift merges for a policy skip, a success, and a failure. */
export function captureResponseFields(result: CaptureResult): Record<string, unknown> {
  if (result.policySkipped) {
    return {
      success: false,
      policy_skipped: true,
      policy_reason: result.error ?? 'excluded_app',
      image_path: null,
      app_name: result.appName,
      window_title: '',
      bundle_id: result.bundleIdentifier ?? null,
      capture_method: 'swift_window_policy',
      has_image: false,
    };
  }
  if (result.success && result.imagePath) {
    return {
      success: true,
      image_path: result.imagePath,
      app_name: result.appName,
      window_title: result.windowTitle,
      ...(result.bundleIdentifier ? { bundle_id: result.bundleIdentifier } : {}),
      perceptual_hash: result.perceptualHash ?? null,
      capture_method: 'swift_window_service',
      has_image: true,
    };
  }
  return {
    success: false,
    image_path: null,
    app_name: result.appName === '' ? 'Unknown' : result.appName,
    window_title: result.windowTitle === '' ? 'Unknown' : result.windowTitle,
    capture_method: 'swift_window_service_failed',
    has_image: false,
    error: result.error ?? 'Unknown capture error',
  };
}
