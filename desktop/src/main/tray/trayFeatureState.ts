import type { BackendApiClient } from '../backend/backendApiClient';
import type { TrayMenuFlags } from './trayController';
import type { BottomDotState, MiddleDotState, TrayState } from './trayManager';

export interface TrayFeatureStateDeps {
  api: BackendApiClient;
  updateFlags: (patch: Partial<TrayMenuFlags>) => void;
  updateTrayState: (patch: Partial<TrayState>) => void;
  log?: (message: string) => void;
  /** Waits between autostart attempts; replaced in tests. */
  pause?: (seconds: number) => Promise<void>;
  isStopping?: () => boolean;
}

type JsonRecord = Record<string, unknown>;

function settingsOf(raw: unknown): JsonRecord {
  const record = raw && typeof raw === 'object' ? (raw as JsonRecord) : {};
  const settings = record.settings;
  return settings && typeof settings === 'object' ? (settings as JsonRecord) : {};
}

function isRunningOf(raw: unknown): boolean {
  return raw !== null && typeof raw === 'object' && (raw as JsonRecord).is_running === true;
}

/** `GET /activity-capture/status` has no `is_running`: it reports whether the scheduler is running as `enabled`, as `ActivityCaptureStatusResponse.isRunning` read it. */
function isActivityCaptureRunningOf(raw: unknown): boolean {
  return raw !== null && typeof raw === 'object' && (raw as JsonRecord).enabled === true;
}

/** `StatusBarItem.getMiddleDotState`: green while the voice listener is on. */
export function middleDot(voiceListenerEnabled: boolean): MiddleDotState {
  return voiceListenerEnabled ? 'G' : 'N';
}

/** `StatusBarItem.getBottomDotState`: green while capture runs, yellow when it is enabled but idle. */
export function bottomDot(activityCaptureEnabled: boolean, activityCaptureActive: boolean): BottomDotState {
  if (activityCaptureActive) return 'G';
  return activityCaptureEnabled ? 'Y' : 'N';
}

/** `StartupFeatureAutostart.defaultRetryDelays`: about five minutes in all. */
export const AUTOSTART_RETRY_DELAYS = [2, 5, 10, 20, 30, 30, 30, 30, 30, 30, 30, 30];

export type AutostartOutcome = 'running' | 'notWanted' | 'gaveUp' | 'stopped';

/** Port of `StartupFeatureAutostart.ensureRunning`: keeps checking until a feature set to start at launch is confirmed running. */
export async function ensureFeatureRunning(options: {
  name: string;
  shouldRun: () => Promise<boolean>;
  isRunning: () => Promise<boolean>;
  start: () => Promise<void>;
  retryDelays?: number[];
  shouldStop?: () => boolean;
  pause?: (seconds: number) => Promise<void>;
  log?: (message: string) => void;
}): Promise<AutostartOutcome> {
  const retryDelays = options.retryDelays ?? AUTOSTART_RETRY_DELAYS;
  const pause = options.pause ?? ((seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000)));
  const log = options.log ?? (() => {});
  for (let attempt = 0; ; attempt += 1) {
    if (options.shouldStop?.()) return 'stopped';
    try {
      if (!(await options.shouldRun())) return 'notWanted';
      if (await options.isRunning()) return 'running';
      await options.start();
      if (await options.isRunning()) return 'running';
      log(`${options.name} did not report running after it was asked to start (attempt ${attempt + 1}).`);
    } catch (error) {
      log(`${options.name} could not be started at launch (attempt ${attempt + 1}): ${error instanceof Error ? error.message : String(error)}`);
    }
    if (attempt >= retryDelays.length) {
      log(`${options.name} is set to start at launch but could not be confirmed running after ${attempt + 1} attempts.`);
      return 'gaveUp';
    }
    await pause(retryDelays[attempt]);
  }
}

/** Port of the `StatusBarManager` feature state: what each menu item shows comes from the backend's settings and run status, and each toggle acts on the feature itself. */
export class TrayFeatureState {
  private voiceListenerEnabled = false;
  private activityCaptureEnabled = false;
  private activityCaptureActive = false;

  constructor(private readonly deps: TrayFeatureStateDeps) {}

  private applyDots(): void {
    this.deps.updateTrayState({ middle: middleDot(this.voiceListenerEnabled), bottom: bottomDot(this.activityCaptureEnabled, this.activityCaptureActive) });
  }

  private log(message: string): void {
    (this.deps.log ?? ((text: string) => console.warn(`[BasilDesktop] ${text}`)))(message);
  }

  async refreshAll(): Promise<void> {
    await Promise.all([this.refreshVoiceListener(), this.refreshActivityCapture(), this.refreshAmbientSuggestions(), this.refreshMeetingDetection()]);
  }

  /** `loadInitialVoiceListenerState`. A failed read keeps the current state. */
  async refreshVoiceListener(): Promise<void> {
    try {
      const raw = await this.deps.api.getJson<JsonRecord>('/settings/voice-listener/settings');
      const enabled = settingsOf(raw).voice_listener_enabled ?? (raw as JsonRecord).voice_listener_enabled;
      if (typeof enabled !== 'boolean') return;
      this.voiceListenerEnabled = enabled;
      this.deps.updateFlags({ voiceListenerEnabled: enabled });
      this.applyDots();
    } catch (error) {
      this.log(`Failed to load the voice listener state: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** `refreshActivityCaptureState`: the item shows when capture is enabled in Settings and is checked while the scheduler runs. */
  async refreshActivityCapture(): Promise<void> {
    try {
      const [settings, status] = await Promise.all([this.deps.api.getJson<unknown>('/settings/activity-capture'), this.deps.api.getJson<unknown>('/activity-capture/status')]);
      this.activityCaptureEnabled = settingsOf(settings).enabled === true;
      this.activityCaptureActive = isActivityCaptureRunningOf(status);
      this.deps.updateFlags({ activityCaptureVisible: this.activityCaptureEnabled, activityCaptureActive: this.activityCaptureActive });
      this.applyDots();
    } catch (error) {
      this.log(`Failed to refresh Activity Capture state: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async refreshAmbientSuggestions(): Promise<void> {
    try {
      const status = (await this.deps.api.getJson<JsonRecord>('/ambient-suggestions/status')) ?? {};
      this.deps.updateFlags({ ambientSuggestionsVisible: status.enabled === true });
    } catch (error) {
      this.log(`Failed to refresh Proactive Suggestions status: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async refreshMeetingDetection(): Promise<void> {
    try {
      const status = (await this.deps.api.getJson<JsonRecord>('/meeting-detection/status')) ?? {};
      this.deps.updateFlags({ meetingDetectionVisible: status.enabled === true, meetingDetectionActive: status.is_running === true });
    } catch (error) {
      this.log(`Failed to refresh Meeting Detection status: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** `toggleVoiceListener`: saves the opposite of the current state and shows what the backend reports; a failure changes nothing. */
  async toggleVoiceListener(): Promise<void> {
    try {
      const raw = await this.deps.api.putJson<JsonRecord>('/settings/voice-listener/settings', { voice_listener_enabled: !this.voiceListenerEnabled });
      const enabled = raw?.voice_listener_enabled ?? settingsOf(raw).voice_listener_enabled;
      if (typeof enabled === 'boolean') this.voiceListenerEnabled = enabled;
    } catch (error) {
      this.log(`Failed to toggle the voice listener: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.deps.updateFlags({ voiceListenerEnabled: this.voiceListenerEnabled });
    this.applyDots();
  }

  /** `toggleActivityCapture`: `POST /activity-capture/toggle`; a failure keeps the current state. */
  async toggleActivityCapture(): Promise<void> {
    const next = !this.activityCaptureActive;
    try {
      await this.deps.api.postJson('/activity-capture/toggle', {});
      this.activityCaptureActive = next;
    } catch (error) {
      this.log(`Failed to toggle Activity Capture: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.deps.updateFlags({ activityCaptureActive: this.activityCaptureActive });
    this.applyDots();
  }

  /** `toggleMeetingDetection`: starts or stops the monitor, then re-reads its status. */
  async toggleMeetingDetection(currentlyRunning: boolean): Promise<void> {
    try {
      await this.deps.api.postJson(currentlyRunning ? '/meeting-detection/stop' : '/meeting-detection/start', {});
    } catch (error) {
      this.log(`Failed to toggle Meeting Detection: ${error instanceof Error ? error.message : String(error)}`);
    }
    await this.refreshMeetingDetection();
  }

  /** The launch-time autostart in `AppDelegate_Startup`: each feature settles on its own and refreshes its menu state when it does. */
  async autostartAtLaunch(): Promise<void> {
    const { api } = this.deps;
    const common = { pause: this.deps.pause, shouldStop: this.deps.isStopping, log: (message: string) => this.log(message) };
    await Promise.all([
      ensureFeatureRunning({
        ...common,
        name: 'Meeting Detection',
        shouldRun: async () => {
          const settings = settingsOf(await api.getJson<unknown>('/settings/meeting-detection'));
          return settings.enabled === true && settings.start_at_startup === true;
        },
        isRunning: async () => isRunningOf(await api.getJson<unknown>('/meeting-detection/status')),
        start: async () => {
          await api.postJson('/meeting-detection/start', {});
        },
      }).then(() => this.refreshMeetingDetection()),
      ensureFeatureRunning({
        ...common,
        name: 'Activity Capture',
        shouldRun: async () => {
          const settings = settingsOf(await api.getJson<unknown>('/settings/activity-capture'));
          return settings.enabled === true && settings.start_at_startup === true;
        },
        isRunning: async () => isActivityCaptureRunningOf(await api.getJson<unknown>('/activity-capture/status')),
        start: async () => {
          await api.postJson('/activity-capture/capture/start', {});
        },
      }).then(() => this.refreshActivityCapture()),
    ]);
  }
}
