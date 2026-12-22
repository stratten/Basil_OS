import type { CaptureResult } from '../windowCapture/windowCaptureService';
import { helperApps, parentBundleId, resolveExcludedApps, type AppCatalogDeps } from './meetingDetectionPanel';
import { asArray, asRecord, bool, errorMessage, logMalformed, num, optionalNum, optionalStr, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilActivityCaptureSettingsBridge';
const RETENTION_DAY_OPTIONS = [0, 7, 14, 30, 60, 90, 180, 365];
const MAX_STORAGE_OPTIONS = [50, 100, 200, 500, 1000, 2000, 5000];
const VALID_FREQUENCY_MINUTES = [0.5, 1, 2, 5, 10];

/** Host services the Activity Capture tab needs beyond the backend. */
export interface ActivityCaptureServices {
  captureActiveWindow: () => Promise<CaptureResult>;
  applyEligibilitySettings: (idleThresholdSeconds: number, postWakeGraceSeconds: number) => void;
  confirmDestructive: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
}

export interface ActivityCapturePanelDeps extends SettingsPanelDeps, AppCatalogDeps {
  services: () => ActivityCaptureServices | null;
  onEnabledChanged: () => void;
}

/** `mapToValidFrequency`: the picker option closest to the backend's minutes. */
export function closestFrequencyMinutes(minutes: number): number {
  return VALID_FREQUENCY_MINUTES.reduce((best, option) => (Math.abs(option - minutes) < Math.abs(best - minutes) ? option : best), VALID_FREQUENCY_MINUTES[0]);
}

/** `ByteCountFormatter` with the file count style: decimal units, whole KB, one decimal for MB, two for GB. */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return 'Zero KB';
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

function timeString(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** `dateFromTimeString`: a valid `HH:MM`, or the current time when the page sent anything else. */
function parseTimeString(value: string): { hour: number; minute: number } {
  const parts = value.split(':');
  const hour = Number(parts[0]);
  const minute = Number(parts[1]);
  if (parts.length === 2 && Number.isInteger(hour) && Number.isInteger(minute) && parts[0] !== '' && parts[1] !== '') return { hour, minute };
  const now = new Date();
  return { hour: now.getHours(), minute: now.getMinutes() };
}

function cleanupResultMessage(prefix: string, response: JsonRecord): string {
  if (response.status === 'partial') {
    const firstError = asArray(response.errors).find((entry): entry is string => typeof entry === 'string') ?? 'Unknown cleanup error';
    return `Error: ${prefix} partially completed — ${firstError}`;
  }
  const parts = [`${prefix}: ${num(response.files_deleted)} files deleted`, `${formatBytes(num(response.space_freed_bytes))} freed`];
  if (num(response.records_deleted) > 0) parts.push(`${num(response.records_deleted)} records deleted`);
  if (num(response.derived_entries_deleted) > 0) parts.push(`${num(response.derived_entries_deleted)} derived entries deleted`);
  return parts.join(', ');
}

export interface ReasoningModelChoice {
  id: string;
  displayName: string;
  provider: string;
  isLocal: boolean;
}

/** `loadAvailableModels` in the Activity Capture and Proactive Suggestions view models: valid local reasoning models first, then API reasoning models when API models are on, each alphabetical. Throws when either list cannot be read. */
export async function fetchReasoningModelChoices(api: SettingsPanelDeps['api']): Promise<ReasoningModelChoice[]> {
  const models: ReasoningModelChoice[] = [];
  const installed = asRecord(await api.getJson<unknown>('/models/installed'));
  for (const [modelType, info] of Object.entries(installed)) {
    for (const variant of Object.values(asRecord(asRecord(info).variants)).map(asRecord)) {
      if (variant.valid === true && asArray(variant.capabilities).includes('reasoning') && typeof variant.model_id === 'string') {
        models.push({ id: variant.model_id, displayName: str(variant.name), provider: modelType, isLocal: true });
      }
    }
  }
  const apiModels = asRecord(await api.getJson<unknown>('/settings/api_models/reasoning'));
  if (bool(apiModels.api_models_enabled ?? apiModels.apiModelsEnabled)) {
    for (const model of asArray(apiModels.models).map(asRecord)) {
      if (typeof model.id === 'string') models.push({ id: model.id, displayName: str(model.display_name ?? model.displayName), provider: str(model.provider), isLocal: false });
    }
  }
  return models.sort((a, b) => (a.isLocal !== b.isLocal ? (a.isLocal ? -1 : 1) : a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : 0));
}

interface ActivityCaptureState {
  enabled: boolean;
  frequencyMinutes: number;
  processingModel: string;
  processingMode: 'realtime' | 'scheduled';
  scheduledHour: number;
  scheduledMinute: number;
  processingMaxRecords: number;
  maxFileAgeDays: number;
  maxStorageMb: number;
  autoCleanupEnabled: boolean;
  excludedBundleIds: string[];
  idleThresholdSeconds: number;
  postWakeGraceSeconds: number;
  retentionDays: number;
  cleanupHour: number;
  cleanupMinute: number;
}

/** Ports `ActivityCaptureSettingsViewModel` and `SettingsShellWindowController+ActivityCaptureSettings`. */
export class ActivityCaptureSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private state: ActivityCaptureState = {
    enabled: false, frequencyMinutes: 5, processingModel: '', processingMode: 'realtime', scheduledHour: 1, scheduledMinute: 0, processingMaxRecords: 0,
    maxFileAgeDays: 30, maxStorageMb: 500, autoCleanupEnabled: false, excludedBundleIds: [], idleThresholdSeconds: 120, postWakeGraceSeconds: 5,
    retentionDays: 30, cleanupHour: 2, cleanupMinute: 0,
  };
  private status: JsonRecord = {};
  private stats: JsonRecord | null = null;
  private models: ReasoningModelChoice[] = [];
  private progress: JsonRecord | null = null;
  private isCancelingProcessing = false;
  private progressPoll: Promise<void> | null = null;
  private loadGeneration = 0;
  private statusMessage: string | null = null;

  constructor(private readonly deps: ActivityCapturePanelDeps) {}

  async handleReady(windowId: string): Promise<void> {
    const generation = ++this.loadGeneration;
    void this.adoptActiveProcessingRun(windowId);
    await Promise.all([this.loadSettings(), this.loadModels(), this.loadStats(), this.loadCleanupSettings(), this.refreshStatus()]);
    if (generation !== this.loadGeneration) return;
    const [availableApps, excludedApps] = await Promise.all([helperApps(this.deps, 'apps.available'), resolveExcludedApps(this.deps, this.state.excludedBundleIds)]);
    this.deps.emit(windowId, BRIDGE, {
      type: 'init', protocolVersion: 1, settings: this.settingsPayload(), status: this.statusPayload(), processingProgress: this.progressPayload(),
      availableModels: this.models, availableApps, excludedApps, retentionDayOptions: RETENTION_DAY_OPTIONS, maxStorageOptions: MAX_STORAGE_OPTIONS, stats: this.stats,
    });
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    const type = str(body.type);
    if (type === 'requestAvailableApps') {
      this.deps.emit(windowId, BRIDGE, { type: 'availableApps', availableApps: await helperApps(this.deps, 'apps.available') });
      return;
    }
    if (type === 'requestStatus') {
      this.deps.emit(windowId, BRIDGE, { type: 'status', status: this.statusPayload() });
      return;
    }
    if (type === 'requestProcessingProgress') {
      const requestId = typeof body.requestId === 'string' ? body.requestId : null;
      this.deps.emit(windowId, BRIDGE, { type: 'progress', processingProgress: this.progressPayload(), ...(requestId ? { requestId } : {}) });
      return;
    }
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('ACTIVITY_CAPTURE_SETTINGS', type);
    if (type === 'requestSearchApps') {
      if (typeof body.query !== 'string') return logMalformed('ACTIVITY_CAPTURE_SETTINGS', type);
      const query = body.query.trim();
      this.deps.emit(windowId, BRIDGE, { type: 'searchAppsResults', requestId, apps: query ? await helperApps(this.deps, 'apps.search', { query }) : [] });
      return;
    }
    if (type === 'requestClearBacklog' || type === 'requestClearAllCaptures') {
      const backlog = type === 'requestClearBacklog';
      const confirmed = await this.deps.services()?.confirmDestructive(
        backlog ? 'Clear Backlog' : 'Clear All Captures',
        backlog ? 'Are you sure you want to clear all pending and failed captures? This action cannot be undone.' : 'Are you sure you want to clear all captures? This deletes every stored capture file and cannot be undone.',
        backlog ? 'Clear Backlog' : 'Clear All Captures',
      );
      if (!confirmed) {
        this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'canceled' });
        return;
      }
    }
    const action = this.actionFor(windowId, type, body);
    if (!action) return logMalformed('ACTIVITY_CAPTURE_SETTINGS', type);
    this.statusMessage = null;
    await action();
    const message = this.statusMessage as string | null;
    const failed = message?.startsWith('Error') === true;
    this.deps.emit(windowId, BRIDGE, { type: 'snapshot', settings: this.settingsPayload(), availableModels: this.models, excludedApps: await resolveExcludedApps(this.deps, this.state.excludedBundleIds), stats: this.stats });
    this.deps.emit(windowId, BRIDGE, { type: 'status', status: this.statusPayload() });
    this.deps.emit(windowId, BRIDGE, { type: 'progress', processingProgress: this.progressPayload() });
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: failed ? 'error' : 'success', ...(message ? { message } : {}) });
  }

  private actionFor(windowId: string, type: string, body: JsonRecord): (() => Promise<void>) | null {
    const n = (key: string) => (typeof body[key] === 'number' && Number.isFinite(body[key]) ? (body[key] as number) : null);
    const int = (key: string) => {
      const value = n(key);
      return value === null ? null : Math.trunc(value);
    };
    switch (type) {
      case 'requestUpdateEnabled': {
        if (typeof body.enabled !== 'boolean') return null;
        const enabled = body.enabled;
        return async () => {
          const updated = await this.putSettings({ enabled }, 'Error: Failed to update activity capture setting');
          if (!updated) return;
          this.deps.onEnabledChanged();
          this.statusMessage = this.state.enabled ? 'Activity capture enabled - menu item now available' : 'Activity capture disabled - menu item hidden';
        };
      }
      case 'requestUpdateFrequencySeconds': {
        const seconds = int('frequencySeconds');
        if (seconds === null) return null;
        return async () => {
          const minutes = seconds / 60;
          if (!(await this.putSettings({ frequency_minutes: minutes }, 'Error: Failed to update capture frequency'))) return;
          this.state.frequencyMinutes = minutes;
          this.statusMessage = `Capture frequency updated to ${seconds < 60 ? `${seconds} seconds` : `${Math.trunc(seconds / 60)} minutes`}`;
        };
      }
      case 'requestUpdateIdleThresholdSeconds':
      case 'requestUpdatePostWakeGraceSeconds': {
        const idle = type === 'requestUpdateIdleThresholdSeconds';
        const seconds = n(idle ? 'idleThresholdSeconds' : 'postWakeGraceSeconds');
        if (seconds === null) return null;
        return async () => {
          const normalized = Math.max(seconds, 0);
          const previous = { ...this.state };
          if (idle) this.state.idleThresholdSeconds = normalized;
          else this.state.postWakeGraceSeconds = normalized;
          this.applyEligibility();
          const updated = await this.putSettings(idle ? { idle_threshold_seconds: normalized } : { post_wake_grace_seconds: normalized }, idle ? 'Error: Failed to update idle capture threshold' : 'Error: Failed to update post-wake capture grace');
          if (!updated) {
            this.state.idleThresholdSeconds = previous.idleThresholdSeconds;
            this.state.postWakeGraceSeconds = previous.postWakeGraceSeconds;
          }
          this.applyEligibility();
          if (updated) this.statusMessage = idle ? 'Idle capture threshold updated' : 'Post-wake capture grace updated';
        };
      }
      case 'requestAddExcludedBundleId':
      case 'requestRemoveExcludedBundleId': {
        if (typeof body.bundleId !== 'string') return null;
        const normalized = parentBundleId(body.bundleId);
        return async () => {
          const current = this.state.excludedBundleIds;
          let next: string[];
          if (type === 'requestAddExcludedBundleId') {
            if (!normalized || current.includes(normalized)) return;
            next = [...current, normalized];
          } else {
            next = current.filter((id) => id !== normalized);
          }
          const ids = [...new Set(next.map((id) => parentBundleId(id.trim())).filter(Boolean))];
          try {
            const response = asRecord(await this.deps.api.putJson<unknown>('/settings/activity-capture', { excluded_bundle_ids: ids }));
            this.state.excludedBundleIds = asArray(asRecord(response.updated_settings).excluded_bundle_ids).filter((id): id is string => typeof id === 'string').map(parentBundleId);
            this.statusMessage = 'Excluded apps updated.';
          } catch {
            this.statusMessage = 'Error: Failed to update excluded apps';
          }
        };
      }
      case 'requestUpdateProcessingModel': {
        if (typeof body.processingModel !== 'string') return null;
        const processingModel = body.processingModel;
        return async () => {
          if (await this.putSettings({ processing_model: processingModel }, 'Error: Failed to update processing model')) this.statusMessage = 'Processing model updated';
        };
      }
      case 'requestUpdateProcessingMode': {
        if (typeof body.processingMode !== 'string') return null;
        const mode = body.processingMode === 'scheduled' ? 'scheduled' : 'realtime';
        return async () => {
          if (await this.putSettings({ processing_mode: mode }, 'Error: Failed to update processing mode')) this.statusMessage = 'Processing mode updated';
        };
      }
      case 'requestUpdateScheduledProcessingTime': {
        if (typeof body.scheduledProcessingTime !== 'string') return null;
        const { hour, minute } = parseTimeString(body.scheduledProcessingTime);
        return async () => {
          this.state.scheduledHour = hour;
          this.state.scheduledMinute = minute;
          try {
            await this.deps.api.putJson('/settings/activity-capture', this.fullPayload({ scheduled_processing_time: timeString(hour, minute) }));
            this.statusMessage = 'Scheduled processing time updated';
          } catch (error) {
            this.statusMessage = `Error updating scheduled processing time: ${errorMessage(error, 'the request failed')}`;
          }
        };
      }
      case 'requestUpdateProcessingMaxRecords': {
        const value = int('processingMaxRecords');
        if (value === null) return null;
        return async () => {
          if (await this.putSettings({ processing_max_records: Math.min(Math.max(value, 0), 1000) }, 'Error: Failed to update items per run')) this.statusMessage = 'Items per run updated';
          else await this.loadSettings();
        };
      }
      case 'requestUpdateAutoCleanupEnabled': {
        if (typeof body.autoCleanupEnabled !== 'boolean') return null;
        const enabled = body.autoCleanupEnabled;
        return async () => {
          if (!(await this.putSettings({ auto_cleanup_enabled: enabled }, 'Error: Failed to update auto cleanup setting'))) return;
          this.state.autoCleanupEnabled = enabled;
          this.statusMessage = `Auto cleanup ${enabled ? 'enabled' : 'disabled'}`;
        };
      }
      case 'requestUpdateRetentionDays': {
        const days = int('retentionDays');
        if (days === null) return null;
        return async () => {
          if (!(await this.postCleanupSettings(days, this.state.cleanupHour, this.state.cleanupMinute, 'Error: Failed to update retention period'))) return;
          this.state.retentionDays = days;
          this.statusMessage = `Retention period updated to ${days} days`;
        };
      }
      case 'requestUpdateCleanupTime': {
        const hour = int('cleanupHour');
        const minute = int('cleanupMinute');
        if (hour === null || minute === null) return null;
        return async () => {
          if (!(await this.postCleanupSettings(this.state.retentionDays, hour, minute, 'Error: Failed to update cleanup time'))) return;
          this.state.cleanupHour = hour;
          this.state.cleanupMinute = minute;
          const label = new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
          this.statusMessage = `Cleanup time updated to ${label}`;
        };
      }
      case 'requestUpdateMaxStorageMb': {
        const mb = int('maxStorageMb');
        if (mb === null) return null;
        return async () => {
          if (!(await this.putSettings({ max_storage_mb: mb }, 'Error: Failed to update maximum storage'))) return;
          this.state.maxStorageMb = mb;
          this.statusMessage = `Maximum storage updated to ${mb} MB`;
        };
      }
      case 'requestTestCapture':
        return () => this.testCapture();
      case 'requestProcessBacklog':
        return async () => {
          try {
            this.statusMessage = 'Processing backlog...';
            const response = asRecord(await this.deps.api.postJson<unknown>('/activity-capture/processing/process-now', {}));
            this.progress = asRecord(asRecord(response.data).progress);
            this.startProgressPoll(windowId);
          } catch (error) {
            this.statusMessage = `Error: Failed to process backlog - ${errorMessage(error, 'the request failed')}`;
          }
        };
      case 'requestCancelProcessing':
        return async () => {
          this.isCancelingProcessing = true;
          try {
            await this.deps.api.postJson('/activity-capture/processing/cancel', {});
          } catch (error) {
            this.isCancelingProcessing = false;
            this.statusMessage = `Error: Failed to cancel processing - ${errorMessage(error, 'the request failed')}`;
          }
        };
      case 'requestClearBacklog':
        return () => this.clearBacklog();
      case 'requestClearAllCaptures':
        return async () => {
          try {
            const response = asRecord(await this.deps.api.postJson<unknown>('/api/v1/capture-management/clear-all', {}, 60_000));
            this.statusMessage = cleanupResultMessage('All captures cleared', response);
            await this.loadStats();
          } catch {
            this.statusMessage = 'Error: Failed to clear captures';
          }
        };
      default:
        return null;
    }
  }

  private async testCapture(): Promise<void> {
    const services = this.deps.services();
    try {
      if (!services) throw new Error('Window capture is not available yet.');
      const result = await services.captureActiveWindow();
      if (result.success && result.imagePath) {
        await this.deps.api.postJson('/capture/process', { image_path: result.imagePath, app_name: result.appName, window_title: result.windowTitle, capture_type: 'manual_test' }, 60_000);
        this.statusMessage = `Test capture completed successfully: ${result.appName} - ${result.windowTitle}`;
      } else {
        this.statusMessage = `Error: ${result.error ?? 'Unknown capture error'}`;
      }
      await this.loadStats();
      await this.refreshStatus();
    } catch (error) {
      this.statusMessage = `Error: Test capture failed - ${errorMessage(error, 'the request failed')}`;
    }
  }

  private async clearBacklog(): Promise<void> {
    try {
      const response = asRecord(await this.deps.api.postJson<unknown>('/activity-capture/processing/clear-backlog', {}, 60_000));
      const data = asRecord(response.data);
      if (response.success === true) {
        this.statusMessage = num(data.deleted_count) > 0
          ? `Backlog deleted: ${num(data.pending_deleted)} pending, ${num(data.ocr_complete_deleted)} OCR complete, ${num(data.failed_deleted)} failed (${num(data.deleted_count)} total)`
          : str(response.message);
      } else {
        this.statusMessage = `Error: ${str(response.message)}`;
      }
      await this.refreshStatus();
    } catch (error) {
      this.statusMessage = `Error: Failed to clear backlog - ${errorMessage(error, 'the request failed')}`;
    }
  }

  /** A backlog pass started earlier may still be running when the tab opens; adopt it so its progress and Cancel stay visible. */
  private async adoptActiveProcessingRun(windowId: string): Promise<void> {
    if (this.progressPoll) return;
    try {
      const progress = asRecord(await this.deps.api.getJson<unknown>('/activity-capture/processing/progress'));
      if (progress.active !== true) return;
      this.progress = progress;
      this.startProgressPoll(windowId);
    } catch {
      // No run to adopt.
    }
  }

  private startProgressPoll(windowId: string): void {
    if (this.progressPoll) return;
    this.progressPoll = (async () => {
      for (;;) {
        try {
          this.progress = asRecord(await this.deps.api.getJson<unknown>('/activity-capture/processing/progress'));
          await this.refreshStatus();
          if (this.progress.active !== true) break;
        } catch (error) {
          this.statusMessage = `Error: Failed to refresh processing progress - ${errorMessage(error, 'the request failed')}`;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      // The progress readout only represents an in-flight run.
      this.isCancelingProcessing = false;
      this.progress = null;
      this.progressPoll = null;
      this.deps.emit(windowId, BRIDGE, { type: 'progress', processingProgress: null });
      this.deps.emit(windowId, BRIDGE, { type: 'status', status: this.statusPayload() });
    })();
  }

  /** The full settings body every Swift update sends, with one field replaced. */
  private fullPayload(overrides: JsonRecord): JsonRecord {
    const s = this.state;
    return {
      enabled: s.enabled, frequency_minutes: s.frequencyMinutes, processing_model: s.processingModel, processing_mode: s.processingMode,
      scheduled_processing_time: timeString(s.scheduledHour, s.scheduledMinute), processing_max_records: s.processingMaxRecords, max_file_age_days: s.maxFileAgeDays,
      max_storage_mb: s.maxStorageMb, auto_cleanup_enabled: s.autoCleanupEnabled, idle_threshold_seconds: s.idleThresholdSeconds, post_wake_grace_seconds: s.postWakeGraceSeconds,
      ...overrides,
    };
  }

  /** PUTs the full settings body and applies the backend's result; on failure sets `failure` as the status message. */
  private async putSettings(overrides: JsonRecord, failure: string): Promise<boolean> {
    try {
      const response = asRecord(await this.deps.api.putJson<unknown>('/settings/activity-capture', this.fullPayload(overrides)));
      this.applySettings(asRecord(response.updated_settings), false);
      return true;
    } catch {
      this.statusMessage = failure;
      return false;
    }
  }

  private async postCleanupSettings(retentionDays: number, cleanupHour: number, cleanupMinute: number, failure: string): Promise<boolean> {
    try {
      await this.deps.api.postJson('/api/v1/capture-management/settings', { auto_cleanup_enabled: this.state.autoCleanupEnabled, retention_days: retentionDays, cleanup_hour: cleanupHour, cleanup_minute: cleanupMinute });
      return true;
    } catch {
      this.statusMessage = failure;
      return false;
    }
  }

  private applySettings(s: JsonRecord, fromLoad: boolean): void {
    const state = this.state;
    if (typeof s.enabled === 'boolean') state.enabled = s.enabled;
    if (Array.isArray(s.excluded_bundle_ids)) state.excludedBundleIds = s.excluded_bundle_ids.filter((id): id is string => typeof id === 'string').map(parentBundleId);
    const frequency = optionalNum(s.frequency_minutes);
    if (frequency !== null) state.frequencyMinutes = fromLoad ? closestFrequencyMinutes(frequency) : frequency;
    if (typeof s.processing_model === 'string') state.processingModel = s.processing_model;
    if (typeof s.processing_mode === 'string') state.processingMode = s.processing_mode === 'scheduled' ? 'scheduled' : 'realtime';
    if (typeof s.processing_max_records === 'number') state.processingMaxRecords = s.processing_max_records;
    if (fromLoad && typeof s.scheduled_processing_time === 'string') {
      const [hour, minute] = s.scheduled_processing_time.split(':').map(Number);
      const valid = Number.isInteger(hour) && Number.isInteger(minute);
      state.scheduledHour = valid ? hour : 1;
      state.scheduledMinute = valid ? minute : 0;
    }
    if (typeof s.max_file_age_days === 'number') state.maxFileAgeDays = s.max_file_age_days;
    if (typeof s.max_storage_mb === 'number') state.maxStorageMb = s.max_storage_mb;
    if (typeof s.auto_cleanup_enabled === 'boolean') state.autoCleanupEnabled = s.auto_cleanup_enabled;
    state.idleThresholdSeconds = num(s.idle_threshold_seconds, fromLoad ? 120 : state.idleThresholdSeconds);
    state.postWakeGraceSeconds = num(s.post_wake_grace_seconds, fromLoad ? 5 : state.postWakeGraceSeconds);
    this.applyEligibility();
  }

  private applyEligibility(): void {
    this.deps.services()?.applyEligibilitySettings(this.state.idleThresholdSeconds, this.state.postWakeGraceSeconds);
  }

  private async loadSettings(): Promise<boolean> {
    try {
      this.applySettings(asRecord(asRecord(await this.deps.api.getJson<unknown>('/settings/activity-capture')).settings), true);
      return true;
    } catch {
      // Swift keeps the previous values when the load fails.
      return false;
    }
  }

  /** Home's quick toggle: reloads the saved settings, then saves the change the way this tab does. A failed reload saves nothing, so stale values never overwrite the saved ones. */
  async setEnabled(enabled: boolean): Promise<boolean> {
    this.statusMessage = null;
    if (!(await this.loadSettings())) return false;
    const updated = await this.putSettings({ enabled }, 'Error: Failed to update activity capture setting');
    if (updated) this.deps.onEnabledChanged();
    return updated;
  }

  private async loadModels(): Promise<void> {
    try {
      const models = await fetchReasoningModelChoices(this.deps.api);
      this.models = models;
      if (!this.state.processingModel && models.length > 0) this.state.processingModel = (models.find((model) => model.isLocal) ?? models[0]).id;
    } catch {
      // The model list stays as it was.
    }
  }

  private async loadStats(): Promise<void> {
    try {
      const s = asRecord(await this.deps.api.getJson<unknown>('/api/v1/capture-management/stats'));
      this.stats = { totalFiles: num(s.total_files), totalSizeBytes: num(s.total_size_bytes), filesLast7Days: num(s.files_last_7_days), filesLast30Days: num(s.files_last_30_days) };
    } catch {
      // Swift keeps the previous stats when the load fails.
    }
  }

  private async loadCleanupSettings(): Promise<void> {
    try {
      const s = asRecord(await this.deps.api.getJson<unknown>('/api/v1/capture-management/settings'));
      this.state.retentionDays = num(s.retention_days, this.state.retentionDays);
      this.state.cleanupHour = num(s.cleanup_hour, this.state.cleanupHour);
      this.state.cleanupMinute = num(s.cleanup_minute, this.state.cleanupMinute);
    } catch {
      // Swift keeps the previous values when the load fails.
    }
  }

  private async refreshStatus(): Promise<void> {
    try {
      const s = asRecord(await this.deps.api.getJson<unknown>('/activity-capture/status'));
      this.status = {
        isSchedulerRunning: bool(s.enabled),
        todaysCaptures: num(s.total_captures_today),
        totalCapturesLast7Days: num(s.total_captures_last_7_days),
        totalCapturesLast30Days: num(s.total_captures_last_30_days),
        pendingCaptures: num(s.pending_captures_count),
        failedCaptures: num(s.failed_captures_count),
        skippedCaptureCount: num(s.skipped_capture_count),
        compactedCaptureCount: num(s.compacted_capture_count),
        nextCaptureTime: typeof s.next_capture_time === 'string' && !Number.isNaN(Date.parse(s.next_capture_time)) ? new Date(s.next_capture_time).toISOString().replace(/\.\d{3}Z$/, 'Z') : (this.status.nextCaptureTime ?? null),
        lastPolicyDecision: optionalStr(s.last_policy_decision),
      };
    } catch {
      // The previous status stays on screen.
    }
  }

  private settingsPayload(): JsonRecord {
    const s = this.state;
    return {
      enabled: s.enabled, frequencySeconds: Math.round(s.frequencyMinutes * 60), idleThresholdSeconds: Math.round(s.idleThresholdSeconds), postWakeGraceSeconds: Math.round(s.postWakeGraceSeconds),
      excludedBundleIds: [...s.excludedBundleIds], processingModel: s.processingModel, processingMode: s.processingMode, scheduledProcessingTime: timeString(s.scheduledHour, s.scheduledMinute),
      processingMaxRecords: s.processingMaxRecords, autoCleanupEnabled: s.autoCleanupEnabled, retentionDays: s.retentionDays, cleanupHour: s.cleanupHour, cleanupMinute: s.cleanupMinute, maxStorageMb: s.maxStorageMb,
    };
  }

  private statusPayload(): JsonRecord {
    return {
      isSchedulerRunning: false, todaysCaptures: 0, totalCapturesLast7Days: 0, totalCapturesLast30Days: 0, pendingCaptures: 0, failedCaptures: 0, skippedCaptureCount: 0, compactedCaptureCount: 0,
      nextCaptureTime: null, lastPolicyDecision: null, ...this.status,
    };
  }

  private progressPayload(): JsonRecord | null {
    const p = this.progress;
    if (!p) return null;
    return {
      active: bool(p.active), total: num(p.total), processed: num(p.processed), succeeded: num(p.succeeded), failed: num(p.failed), remaining: num(p.remaining),
      etaSeconds: optionalNum(p.eta_seconds), cancelRequested: bool(p.cancel_requested) || this.isCancelingProcessing, processingStrategy: optionalStr(p.processing_strategy), analysisConcurrency: optionalNum(p.analysis_concurrency),
    };
  }
}
