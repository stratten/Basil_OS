import { loadTranscriptionModels, swapTranscriptionModel } from '../transcription/transcriptionModels';
import { readPermissionsSnapshot } from './profileAndPermissions';
import type { ReasoningDefaultsModel } from './reasoningDefaultsModel';
import { asRecord, attempt, bool, errorMessage, logMalformed, requestIdOf, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilHomeSettingsBridge';
const TAG = 'HOME_SETTINGS';
const SETUP_STATE_TIMEOUT_MS = 4_000;

export const HOME_TOGGLE_FIELDS = [
  'enableMonitoringAtStartup',
  'enableVoiceListenerAtStartup',
  'startActivityCaptureAtLaunch',
  'startMeetingDetectionAtLaunch',
  'activityCaptureEnabled',
  'meetingDetectionEnabled',
  'proactiveSuggestionsEnabled',
  'diagnosticLoggingEnabled',
] as const;
export type HomeToggleField = (typeof HOME_TOGGLE_FIELDS)[number];

export function homeToggleFailureMessage(field: HomeToggleField): string {
  switch (field) {
    case 'enableMonitoringAtStartup':
    case 'enableVoiceListenerAtStartup':
      return 'Failed to update startup behavior.';
    case 'startActivityCaptureAtLaunch':
      return 'Failed to update Activity Capture startup preference.';
    case 'startMeetingDetectionAtLaunch':
      return 'Failed to update Meeting/Call Detection startup preference.';
    case 'activityCaptureEnabled':
      return 'Failed to update Activity Capture.';
    case 'meetingDetectionEnabled':
      return 'Failed to update Meeting/Call Detection.';
    case 'proactiveSuggestionsEnabled':
      return 'Failed to update Proactive Suggestions.';
    case 'diagnosticLoggingEnabled':
      return 'Failed to change diagnostic logging.';
  }
}

/** `SetupAssistantPendingStateModel`: the resume card shows while setup is pending, and a skip never reads as complete. */
export function setupAssistantFlags(raw: unknown): { pending: boolean; completed: boolean } {
  const state = asRecord(asRecord(raw).state);
  const pending = bool(state.pending_setup_assistant);
  return { pending, completed: bool(state.completed) && !pending };
}

export interface FeatureToggle {
  setEnabled(enabled: boolean): Promise<boolean>;
}

export interface DiagnosticLoggingControl {
  readonly isEnabled: boolean;
  enable(): void;
  disable(): void;
  revealFolder(): void;
}

export interface HomeSettingsPanelDeps extends SettingsPanelDeps {
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  reasoning: ReasoningDefaultsModel;
  activityCapture: FeatureToggle;
  meetingDetection: FeatureToggle;
  proactiveSuggestions: FeatureToggle;
  diagnosticLogging: DiagnosticLoggingControl;
  openSetupAssistant: () => boolean;
  openPowerUserGuide: () => boolean;
  reportProblem: () => Promise<void>;
  syncTray: () => void;
}

/** Port of `SettingsShellWindowController+HomeSettings.swift`. Each source loads on its own, so a failure makes only its card unavailable. */
export class HomeSettingsPanel implements SettingsPanelModule {
  readonly bridges = new Set([BRIDGE]);
  private generation = 0;

  constructor(private readonly deps: HomeSettingsPanelDeps) {}

  async buildFields(): Promise<JsonRecord> {
    const { api, reasoning } = this.deps;
    const [permissions, setupState, behavior, activity, meeting, ambient, , transcription] = await Promise.all([
      readPermissionsSnapshot(this.deps.forwardToNativeHelper),
      attempt(() => api.getJson<unknown>('/setup-assistant/state', SETUP_STATE_TIMEOUT_MS)),
      attempt(() => api.getJson<unknown>('/settings/behavior')),
      attempt(() => api.getJson<unknown>('/settings/activity-capture')),
      attempt(() => api.getJson<unknown>('/settings/meeting-detection')),
      attempt(() => api.getJson<unknown>('/settings/ambient-suggestions')),
      reasoning.loadReasoningModels(),
      loadTranscriptionModels(api),
    ]);
    const granted = Object.values(permissions).filter((value) => value === 'granted').length;
    const setup = setupAssistantFlags(setupState);
    const behaviorSettings = asRecord(asRecord(behavior).settings);
    const behaviorAvailable = typeof behaviorSettings.enable_monitoring_at_startup === 'boolean' && typeof behaviorSettings.enable_voice_listener_at_startup === 'boolean';
    const activitySettings = activity ? asRecord(asRecord(activity).settings) : null;
    const meetingSettings = meeting ? asRecord(asRecord(meeting).settings) : null;
    const ambientSettings = ambient ? asRecord(asRecord(ambient).settings) : null;
    const { state } = reasoning;
    return {
      setupAssistantPending: setup.pending,
      setupAssistantCompleted: setup.completed,
      setupAssistantStateAvailable: setupState !== null,
      permissionsGrantedCount: granted,
      permissionsTotalCount: 5,
      enableMonitoringAtStartup: behaviorAvailable && behaviorSettings.enable_monitoring_at_startup === true,
      enableVoiceListenerAtStartup: behaviorAvailable && behaviorSettings.enable_voice_listener_at_startup === true,
      startActivityCaptureAtLaunch: bool(activitySettings?.start_at_startup),
      startMeetingDetectionAtLaunch: bool(meetingSettings?.start_at_startup),
      backgroundBehaviorAvailable: behaviorAvailable,
      activityCaptureEnabled: bool(activitySettings?.enabled),
      activityCaptureAvailable: activitySettings !== null,
      meetingDetectionEnabled: bool(meetingSettings?.enabled),
      meetingDetectionAvailable: meetingSettings !== null,
      proactiveSuggestionsEnabled: bool(ambientSettings?.enabled),
      proactiveSuggestionsAvailable: ambientSettings !== null,
      localModels: state.localModels,
      apiModels: state.apiModels,
      customModels: state.customModels,
      selectedModelId: state.selectedModelId,
      useApiModels: state.useApiModels,
      reasoningModelsAvailable: reasoning.error === null,
      localTranscriptionModels: transcription.options.filter((model) => !model.isApiModel).map(transcriptionPayload),
      apiTranscriptionModels: transcription.options.filter((model) => model.isApiModel).map(transcriptionPayload),
      selectedTranscriptionModelId: transcription.currentModelId,
      transcriptionModelsAvailable: true,
      diagnosticLoggingEnabled: this.deps.diagnosticLogging.isEnabled,
    };
  }

  async handleReady(windowId: string): Promise<void> {
    const generation = ++this.generation;
    const fields = await this.buildFields();
    if (generation === this.generation) this.deps.emit(windowId, BRIDGE, { type: 'init', protocolVersion: 1, fields });
  }

  /** Rebuilds the snapshot after a change and reports the result, dropping a snapshot a newer load superseded. */
  private async finish(windowId: string, requestId: string, succeeded: boolean, message: string | null): Promise<void> {
    const generation = ++this.generation;
    const fields = await this.buildFields();
    if (generation !== this.generation) return;
    this.deps.emit(windowId, BRIDGE, { type: 'snapshot', fields });
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: succeeded ? 'success' : 'error', ...(succeeded || !message ? {} : { message }) });
  }

  private result(windowId: string, requestId: string, succeeded: boolean, message?: string): void {
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: succeeded ? 'success' : 'error', ...(succeeded || !message ? {} : { message }) });
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    const type = typeof body.type === 'string' ? body.type : '';
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed(TAG, type);
    switch (type) {
      case 'updateToggle': {
        const field = body.field;
        if (!(HOME_TOGGLE_FIELDS as readonly unknown[]).includes(field) || typeof body.value !== 'boolean') return logMalformed(TAG, type);
        const succeeded = await this.applyToggle(field as HomeToggleField, body.value);
        await this.finish(windowId, requestId, succeeded, homeToggleFailureMessage(field as HomeToggleField));
        return;
      }
      case 'updateSelectedModel': {
        if (typeof body.modelId !== 'string') return logMalformed(TAG, type);
        const modelId = body.modelId;
        const { reasoning } = this.deps;
        if (!reasoning.isModelAvailable(modelId)) return this.result(windowId, requestId, false, 'That reasoning model is no longer available.');
        reasoning.error = null;
        await reasoning.updateSelectedModel(modelId);
        await this.finish(windowId, requestId, reasoning.state.selectedModelId === modelId && reasoning.error === null, 'Failed to update the default reasoning model.');
        return;
      }
      case 'updateSelectedTranscriptionModel': {
        if (typeof body.modelId !== 'string') return logMalformed(TAG, type);
        const modelId = body.modelId;
        const available = await loadTranscriptionModels(this.deps.api);
        if (!available.options.some((model) => model.id === modelId)) return this.result(windowId, requestId, false, 'That transcription model is no longer available.');
        try {
          await swapTranscriptionModel(this.deps.api, modelId);
        } catch (error) {
          return this.result(windowId, requestId, false, `Failed to activate the transcription model: ${errorMessage(error, 'the request failed')}`);
        }
        await this.finish(windowId, requestId, true, null);
        return;
      }
      case 'openSetupAssistant':
        return this.result(windowId, requestId, this.deps.openSetupAssistant(), 'Unable to open the Setup Assistant.');
      case 'openPowerUserGuide':
        return this.result(windowId, requestId, this.deps.openPowerUserGuide(), 'Unable to open the Capabilities Guide.');
      case 'reportProblem':
        await this.deps.reportProblem();
        return this.result(windowId, requestId, true);
      case 'revealDiagnosticLogs':
        this.deps.diagnosticLogging.revealFolder();
        return this.result(windowId, requestId, true);
      default:
        return logMalformed(TAG, type);
    }
  }

  private async putFlag(path: string, patch: JsonRecord): Promise<boolean> {
    try {
      await this.deps.api.putJson(path, patch);
      return true;
    } catch {
      return false;
    }
  }

  private async applyToggle(field: HomeToggleField, value: boolean): Promise<boolean> {
    switch (field) {
      case 'enableMonitoringAtStartup':
        return this.putFlag('/settings/behavior', { enable_monitoring_at_startup: value });
      case 'enableVoiceListenerAtStartup':
        return this.putFlag('/settings/behavior', { enable_voice_listener_at_startup: value });
      case 'startActivityCaptureAtLaunch':
        return this.putFlag('/settings/activity-capture', { start_at_startup: value });
      case 'startMeetingDetectionAtLaunch': {
        const succeeded = await this.putFlag('/settings/meeting-detection', value ? { enabled: true, start_at_startup: true } : { start_at_startup: false });
        if (succeeded) this.deps.syncTray();
        return succeeded;
      }
      case 'activityCaptureEnabled':
        return this.deps.activityCapture.setEnabled(value);
      case 'meetingDetectionEnabled':
        return this.deps.meetingDetection.setEnabled(value);
      case 'proactiveSuggestionsEnabled':
        return this.deps.proactiveSuggestions.setEnabled(value);
      case 'diagnosticLoggingEnabled': {
        const { diagnosticLogging } = this.deps;
        if (value) diagnosticLogging.enable();
        else diagnosticLogging.disable();
        return diagnosticLogging.isEnabled === value;
      }
    }
  }
}

function transcriptionPayload(model: { id: string; displayName: string; isApiModel: boolean; provider: string | null }): JsonRecord {
  return { id: model.id, displayName: model.displayName, isApiModel: model.isApiModel, ...(model.provider ? { provider: model.provider } : {}) };
}
