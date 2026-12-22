import { capabilityGroups, deleteModelInformativeText, LOCAL_VISION_FALLBACK_MODEL_ID, parseAvailableModels, progressMetadata, type ModelGroups, type ModelInfo, type ModelStatus } from './modelsCatalog';
import { asRecord, errorMessage, logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilModelsSettingsBridge';
const ACTIVE_BACKEND_STATUSES = new Set(['queued', 'downloading']);
const TERMINAL_POLL_STATUSES = new Set(['not_found', 'error', 'user_canceled']);
const POLL_INTERVAL_MS = 1_000;
const SNAPSHOT_DEBOUNCE_MS = 200;

export interface ModelsPanelDeps extends SettingsPanelDeps {
  confirmDestructive: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
}

/** Port of `SettingsShellWindowController+ModelsSettings` and `ModelDownloadViewModel`: the backend's download manager is the source of truth, and each poller here only observes it. */
export class ModelsSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private groups: ModelGroups = new Map();
  private isLoaded = false;
  private loadFailed = false;
  private readonly activeDownloads = new Set<string>();
  private readonly downloadProgress = new Map<string, number>();
  private readonly downloadMetadata = new Map<string, JsonRecord>();
  private readonly pollers = new Map<string, { canceled: boolean }>();
  private readonly logStreams = new Map<string, AbortController>();
  private localVisionFallbackEnabled = false;
  private reasoningFallbackEnabled = true;
  private reasoningFallbackModelId = '';
  private deviceMemoryGB: number | null = null;
  private loadGeneration = 0;
  private subscribed = false;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: ModelsPanelDeps) {}

  private readonly sleep = (ms: number) => (this.deps.sleep ? this.deps.sleep(ms) : new Promise<void>((resolve) => setTimeout(resolve, ms)));

  private allModels(): ModelInfo[] {
    return [...this.groups.values()].flat();
  }

  private currentModel(id: string): ModelInfo | undefined {
    return this.allModels().find((model) => model.id === id);
  }

  private setStatus(id: string, status: ModelStatus): ModelInfo | null {
    for (const models of this.groups.values()) {
      const model = models.find((m) => m.id === id);
      if (model) {
        model.status = status;
        return model;
      }
    }
    return null;
  }

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    return {
      type,
      ...(type === 'init' ? { protocolVersion: 1 } : {}),
      isLoadingModels: !this.isLoaded,
      localVisionFallbackEnabled: this.localVisionFallbackEnabled,
      isLocalVisionFallbackModelInstalled: this.currentModel(LOCAL_VISION_FALLBACK_MODEL_ID)?.status.kind === 'available',
      reasoningFallbackEnabled: this.reasoningFallbackEnabled,
      reasoningFallbackModelId: this.reasoningFallbackModelId,
      reasoningGroups: capabilityGroups(this.groups, 'reasoning', this.downloadProgress, this.downloadMetadata),
      transcriptionGroups: capabilityGroups(this.groups, 'transcription', this.downloadProgress, this.downloadMetadata),
      ...(this.deviceMemoryGB !== null && this.deviceMemoryGB > 0 ? { deviceMemoryGb: this.deviceMemoryGB } : {}),
    };
  }

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private sendSnapshot(): void {
    this.send(this.stateEvent('snapshot'));
  }

  private result(requestId: string, status: 'success' | 'error' | 'canceled', message?: string): void {
    this.send({ type: 'intentResult', requestId, status, ...(message ? { message } : {}) });
  }

  /** `objectWillChange` debounced by 200 ms: reconcile the log streams, then push a snapshot. */
  private changed(): void {
    if (!this.subscribed || this.snapshotTimer) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.reconcileLogStreams();
      this.sendSnapshot();
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  private async modelSettings(): Promise<JsonRecord> {
    const settings = asRecord(await this.deps.api.getJson<unknown>('/settings/models')).settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid model settings response');
    return settings as JsonRecord;
  }

  async loadModels(): Promise<void> {
    try {
      this.groups = parseAvailableModels(await this.deps.api.getJson<unknown>('/models/available'));
      this.loadFailed = false;
      this.isLoaded = true;
    } catch {
      this.loadFailed = true;
      this.isLoaded = true;
      this.changed();
      return;
    }
    try {
      const settings = await this.modelSettings();
      this.localVisionFallbackEnabled = settings.local_vision_fallback_enabled === true;
    } catch {
      // Swift keeps the previous value.
    }
    try {
      const settings = await this.modelSettings();
      this.reasoningFallbackEnabled = typeof settings.reasoning_fallback_enabled === 'boolean' ? settings.reasoning_fallback_enabled : true;
      this.reasoningFallbackModelId = typeof settings.reasoning_fallback_model_id === 'string' ? settings.reasoning_fallback_model_id : '';
    } catch {
      // Swift keeps the previous values.
    }
    try {
      const ram = asRecord(await this.deps.api.getJson<unknown>('/models/system-info')).totalRamGB;
      this.deviceMemoryGB = Number.isInteger(ram) && (ram as number) > 0 ? (ram as number) : null;
    } catch {
      this.deviceMemoryGB = null;
    }
    await this.restoreActiveDownloads();
    this.changed();
  }

  private progressPath(model: ModelInfo): string {
    return `/models/predefined/${model.modelType}/${model.variantId}/download/progress`;
  }

  /** `restoreActiveDownloadsFromBackend`. */
  private async restoreActiveDownloads(): Promise<void> {
    for (const model of this.allModels().filter((m) => m.status.kind !== 'available')) {
      try {
        const dict = asRecord(await this.deps.api.getJson<unknown>(this.progressPath(model), 5_000));
        const status = typeof dict.status === 'string' ? dict.status : 'not_found';
        if (!ACTIVE_BACKEND_STATUSES.has(status)) continue;
        const progress = typeof dict.progress === 'number' ? dict.progress : 0;
        this.downloadProgress.set(model.id, progress);
        this.downloadMetadata.set(model.id, progressMetadata(dict, status));
        this.activeDownloads.add(model.id);
        const updated = this.setStatus(model.id, { kind: 'downloading', progress });
        if (updated && !this.pollers.has(model.id)) this.startPolling(updated);
      } catch {
        // Nothing to restore for this model.
      }
    }
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    this.loadGeneration += 1;
    const generation = this.loadGeneration;
    const wasSubscribed = this.subscribed;
    this.subscribed = false;
    await this.loadModels();
    if (generation !== this.loadGeneration) return;
    if (this.loadFailed) {
      this.subscribed = wasSubscribed;
      this.send({ type: 'loadError', message: 'Failed to load model settings.' });
      return;
    }
    this.subscribed = true;
    this.send(this.stateEvent('init'));
    this.reconcileLogStreams();
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    const requestId = requestIdOf(body);
    const modelId = typeof body.modelId === 'string' ? body.modelId : null;
    switch (type) {
      case 'requestDownloadModel':
      case 'requestCancelDownload':
      case 'requestDeleteModel': {
        if (!requestId || modelId === null) return logMalformed('MODELS_SETTINGS', type);
        const model = this.currentModel(modelId);
        if (!model) return this.result(requestId, 'error', 'This model is no longer available.');
        if (type === 'requestDownloadModel') return this.download(requestId, model);
        if (type === 'requestCancelDownload') return this.cancel(requestId, model);
        return this.delete(requestId, model);
      }
      case 'requestUpdateVisionFallback':
        if (!requestId || typeof body.enabled !== 'boolean') return logMalformed('MODELS_SETTINGS', type);
        await this.updateFallback({ local_vision_fallback_enabled: body.enabled, local_vision_model_id: LOCAL_VISION_FALLBACK_MODEL_ID }, () => {
          this.localVisionFallbackEnabled = body.enabled as boolean;
        });
        this.sendSnapshot();
        return this.result(requestId, 'success');
      case 'requestUpdateReasoningFallback':
        if (!requestId || typeof body.enabled !== 'boolean' || typeof body.modelId !== 'string') return logMalformed('MODELS_SETTINGS', type);
        await this.updateFallback({ reasoning_fallback_enabled: body.enabled, reasoning_fallback_model_id: body.modelId }, () => {
          this.reasoningFallbackEnabled = body.enabled as boolean;
          this.reasoningFallbackModelId = body.modelId as string;
        });
        this.sendSnapshot();
        return this.result(requestId, 'success');
      default:
        logMalformed('MODELS_SETTINGS', type || 'unknown');
    }
  }

  /** `updateLocalVisionFallback` and `updateReasoningFallback`: write the whole settings object back; on failure reload what the backend has. */
  private async updateFallback(patch: JsonRecord, apply: () => void): Promise<void> {
    try {
      const settings = await this.modelSettings();
      await this.deps.api.putJson('/settings/models', { ...settings, ...patch });
      apply();
    } catch {
      try {
        const settings = await this.modelSettings();
        this.localVisionFallbackEnabled = settings.local_vision_fallback_enabled === true;
        this.reasoningFallbackEnabled = typeof settings.reasoning_fallback_enabled === 'boolean' ? settings.reasoning_fallback_enabled : true;
        this.reasoningFallbackModelId = typeof settings.reasoning_fallback_model_id === 'string' ? settings.reasoning_fallback_model_id : '';
      } catch {
        // Keep the current values.
      }
    }
  }

  /** `downloadModel`: the request is accepted at once and the backend call runs behind it, so a later failure shows on the row. */
  private download(requestId: string, model: ModelInfo): void {
    this.activeDownloads.add(model.id);
    void (async () => {
      try {
        await this.deps.api.postJson('/models/download', { request: { model_type: model.modelType, variant: model.variantId } }, 30_000);
        const updated = this.setStatus(model.id, { kind: 'downloading', progress: 0 });
        if (updated) this.startPolling(updated);
      } catch (error) {
        this.activeDownloads.delete(model.id);
        this.setStatus(model.id, { kind: 'error', message: errorMessage(error, 'Failed to start download.') });
      }
      this.changed();
    })();
    this.sendSnapshot();
    this.result(requestId, 'success');
  }

  private async cancel(requestId: string, model: ModelInfo): Promise<void> {
    try {
      await this.deps.api.postJson('/models/cancel', { model_type: model.modelType, variant: model.variantId });
    } catch {
      // Swift clears the local state even when the backend cannot be told.
    }
    this.stopPolling(model.id);
    this.activeDownloads.delete(model.id);
    this.downloadProgress.delete(model.id);
    this.downloadMetadata.delete(model.id);
    this.setStatus(model.id, { kind: 'downloadable' });
    this.sendSnapshot();
    this.result(requestId, 'success');
  }

  private async delete(requestId: string, model: ModelInfo): Promise<void> {
    const confirmed = await this.deps.confirmDestructive(`Delete "${model.name}"?`, deleteModelInformativeText(model.size), 'Delete');
    if (!confirmed) return this.result(requestId, 'canceled');
    this.activeDownloads.delete(model.id);
    try {
      await this.deps.api.deleteJson(`/models/predefined/${model.modelType}/${model.variantId}`);
      try {
        const status = asRecord(await this.deps.api.getJson<unknown>(`/models/predefined/${model.modelType}/${model.variantId}/status`));
        const size = asRecord(await this.deps.api.getJson<unknown>(`/models/predefined/${model.modelType}/${model.variantId}/size`));
        const target = (this.groups.get(model.modelType) ?? []).find((m) => m.name === model.name);
        if (target) {
          target.status = status.is_downloaded === true ? { kind: 'available', path: '' } : { kind: 'downloadable' };
          target.size = typeof size.size === 'number' ? size.size : 0;
        }
      } catch {
        // Swift leaves the row as it was when the status check fails.
      }
    } catch (error) {
      const message = errorMessage(error, 'Failed to delete the model.');
      for (const models of this.groups.values()) for (const m of models) if (m.name === model.name) m.status = { kind: 'error', message };
    }
    this.sendSnapshot();
    const status = this.currentModel(model.id)?.status;
    if (status?.kind === 'error') this.result(requestId, 'error', status.message);
    else this.result(requestId, 'success');
  }

  private stopPolling(id: string): void {
    const poller = this.pollers.get(id);
    if (poller) poller.canceled = true;
    this.pollers.delete(id);
  }

  /** `startPollingProgress`: one-second HTTP polls until the backend reports completion or a terminal status. */
  private startPolling(model: ModelInfo): void {
    this.downloadProgress.set(model.id, 0);
    this.stopPolling(model.id);
    const poller = { canceled: false };
    this.pollers.set(model.id, poller);
    void (async () => {
      while (!poller.canceled) {
        try {
          const dict = asRecord(await this.deps.api.getJson<unknown>(this.progressPath(model), 5_000));
          if (poller.canceled) break;
          const progress = typeof dict.progress === 'number' ? dict.progress : 0;
          const status = typeof dict.status === 'string' ? dict.status : 'downloading';
          this.downloadMetadata.set(model.id, progressMetadata(dict, status));
          if (TERMINAL_POLL_STATUSES.has(status)) {
            await this.loadModels();
            this.downloadProgress.delete(model.id);
            this.downloadMetadata.delete(model.id);
            this.activeDownloads.delete(model.id);
            this.changed();
            break;
          }
          if (progress >= 1) {
            this.downloadProgress.delete(model.id);
            this.downloadMetadata.delete(model.id);
            this.activeDownloads.delete(model.id);
            this.changed();
            await this.loadModels();
            break;
          }
          this.downloadProgress.set(model.id, progress);
          const current = this.currentModel(model.id);
          if (current?.status.kind === 'downloading') current.status = { kind: 'downloading', progress };
          this.changed();
          if (status === 'completed') break;
        } catch {
          // A failed poll retries on the next tick.
        }
        await this.sleep(POLL_INTERVAL_MS);
      }
      if (this.pollers.get(model.id) === poller) this.pollers.delete(model.id);
    })();
  }

  /** `reconcileModelsLogStreams`: one log stream per active download. */
  private reconcileLogStreams(): void {
    for (const id of this.activeDownloads) {
      if (!this.logStreams.has(id)) this.startLogStream(id);
    }
    for (const [id, controller] of this.logStreams) {
      if (!this.activeDownloads.has(id)) {
        controller.abort();
        this.logStreams.delete(id);
      }
    }
  }

  private startLogStream(id: string): void {
    const model = this.currentModel(id);
    if (!model) return;
    const controller = new AbortController();
    this.logStreams.set(id, controller);
    void this.deps.api
      .streamLines(`/models/predefined/${model.modelType}/${model.variantId}/logs`, (line) => {
        if (!this.activeDownloads.has(id)) return controller.abort();
        if (!line.startsWith('data: ')) return;
        try {
          const log = asRecord(JSON.parse(line.slice(6))).log;
          if (typeof log === 'string') this.send({ type: 'downloadLogLine', modelId: id, message: log.startsWith('data: ') ? log.slice(6) : log });
        } catch {
          // Not a log event.
        }
      }, controller.signal)
      .catch(() => {})
      .finally(() => {
        if (this.logStreams.get(id) === controller) this.logStreams.delete(id);
      });
  }

  /** `tearDownModelsSettings` and `ModelDownloadViewModel.cleanup`. */
  handleSettingsClosed(): void {
    this.subscribed = false;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    for (const controller of this.logStreams.values()) controller.abort();
    this.logStreams.clear();
    for (const id of [...this.pollers.keys()]) this.stopPolling(id);
    this.activeDownloads.clear();
    this.downloadProgress.clear();
    this.downloadMetadata.clear();
    this.windowId = null;
  }
}
