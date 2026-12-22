import { dialog, nativeImage, powerMonitor, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { NativeHelperClient } from '../nativeHelper/nativeHelperClient';
import { CaptureEligibilityMonitor, handleCaptureRequest, type SessionStateSnapshot } from './captureRequestResponder';
import { captureActiveWindow, captureFailure, captureScreenRegion, captureSuccess, captureTempDirectory, differenceHashFromBitmap, type BrowserWindowCandidate, type CaptureResult } from './windowCaptureService';

export interface CaptureWiringDeps {
  backendApi: BackendApiClient;
  helper: NativeHelperClient;
  helperStarted: () => Promise<unknown>;
}

/** The activity-capture services: the eligibility monitor, the backend's capture-request answerer, and the services the renderer coordinator uses. */
export function createCaptureServices(deps: CaptureWiringDeps) {
  const { backendApi, helper } = deps;
  const captureEligibility = new CaptureEligibilityMonitor(async () => {
    const res = await backendApi.getJson<{ settings?: { idle_threshold_seconds?: unknown; post_wake_grace_seconds?: unknown } }>('/settings/activity-capture');
    const idle = Number(res?.settings?.idle_threshold_seconds);
    const grace = Number(res?.settings?.post_wake_grace_seconds);
    return Number.isFinite(idle) && Number.isFinite(grace) ? { idleThresholdSeconds: idle, postWakeGraceSeconds: grace } : null;
  });
  const windowCaptureDeps = {
    differenceHash: (imagePath: string) => {
      const image = nativeImage.createFromPath(imagePath);
      if (image.isEmpty()) return null;
      const { width, height } = image.getSize();
      return differenceHashFromBitmap(image.toBitmap(), width, height);
    },
    openScreenRecordingSettings: () => void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'),
  };
  /** Windows and Linux have no System Events script; the helper's frontmost-window capture fills the same result. */
  const helperCaptureActiveWindow = async (): Promise<CaptureResult> => {
    await deps.helperStarted();
    const res = (await helper.request('capture.captureFrontmostWindow', { includeMetadata: true })) as Record<string, unknown>;
    const appName = typeof res.appName === 'string' ? res.appName : 'Unknown';
    const windowTitle = typeof res.windowTitle === 'string' ? res.windowTitle : '';
    const bundleId = typeof res.bundleId === 'string' && res.bundleId !== '' ? res.bundleId : null;
    if (typeof res.imageBase64 !== 'string') return captureFailure(appName, windowTitle, String(res.error ?? 'Unknown capture error'), bundleId);
    const imagePath = path.join(captureTempDirectory(), `capture_${Date.now()}.png`);
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, Buffer.from(res.imageBase64, 'base64'));
    return captureSuccess(imagePath, appName, windowTitle, bundleId, typeof res.dhash === 'string' ? res.dhash : windowCaptureDeps.differenceHash(imagePath));
  };
  const answerCaptureRequest = (json: Record<string, unknown>) =>
    handleCaptureRequest(json, {
      ...windowCaptureDeps,
      eligibility: captureEligibility,
      sessionState: async () => {
        if (process.platform !== 'darwin') {
          return { screenLocked: powerMonitor.getSystemIdleState(1) === 'locked', screensaverActive: false, displayAsleep: false, idleSeconds: powerMonitor.getSystemIdleTime() };
        }
        await deps.helperStarted();
        return (await helper.request('system.sessionState', {})) as SessionStateSnapshot;
      },
      onScreenWindows: async () => {
        await deps.helperStarted();
        const res = (await helper.request('capture.listOnScreenWindows', {})) as { windows?: BrowserWindowCandidate[] };
        return Array.isArray(res.windows) ? res.windows : [];
      },
      postCaptureResponse: async (body) => {
        await backendApi.postJson('/capture/capture-response', body, 10_000).catch(() => {});
      },
      ...(process.platform === 'darwin' ? {} : { captureActiveWindow: helperCaptureActiveWindow }),
    });
  const activityCaptureServices = {
    captureActiveWindow: () => (process.platform === 'darwin' ? captureActiveWindow(new Set(), windowCaptureDeps) : helperCaptureActiveWindow()),
    applyEligibilitySettings: (idle: number, grace: number) => captureEligibility.applySettings(idle, grace),
    confirmDestructive: async (title: string, message: string, confirmLabel: string) => {
      const { response } = await dialog.showMessageBox({ type: 'warning', message: title, detail: message, buttons: ['Cancel', confirmLabel], defaultId: 0, cancelId: 0 });
      return response === 1;
    },
  };
  powerMonitor.on('lock-screen', () => captureEligibility.handleSessionEvent('screenLocked'));
  powerMonitor.on('unlock-screen', () => captureEligibility.handleSessionEvent('screenUnlocked'));
  const captureRegion = () => (process.platform === 'darwin' ? captureScreenRegion() : helperCaptureActiveWindow());
  return { captureEligibility, answerCaptureRequest, activityCaptureServices, captureRegion };
}
