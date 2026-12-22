import { asArray, asRecord, logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilMemoriesSettingsBridge';
const NOT_LOADED = 'Memories settings have not finished loading.';
const unreadable = () => new Error('Basil returned Memories data that could not be read.');

/** `ZettelSettingsData` in camelCase, the shape both the page and the payload use. */
export interface ZettelSettings {
  enabledSources: string[];
  historyDays: number;
  cardingEnabled: boolean;
  cardingIntervalMinutes: number;
  limitPerSourcePerPass: number;
  narrativeEnabled: boolean;
  narrativeModel: string;
  narrativeMode: string;
  narrativeScheduledTime: string;
  narrativeIntervalMinutes: number;
  narrativeBatchSize: number;
  narrativeMaxAttempts: number;
  narrativeMaxRecords: number;
}

const FIELDS: Array<[keyof ZettelSettings, string, 'strings' | 'int' | 'bool' | 'string']> = [
  ['enabledSources', 'enabled_sources', 'strings'],
  ['historyDays', 'history_days', 'int'],
  ['cardingEnabled', 'carding_enabled', 'bool'],
  ['cardingIntervalMinutes', 'carding_interval_minutes', 'int'],
  ['limitPerSourcePerPass', 'limit_per_source_per_pass', 'int'],
  ['narrativeEnabled', 'narrative_enabled', 'bool'],
  ['narrativeModel', 'narrative_model', 'string'],
  ['narrativeMode', 'narrative_mode', 'string'],
  ['narrativeScheduledTime', 'narrative_scheduled_time', 'string'],
  ['narrativeIntervalMinutes', 'narrative_interval_minutes', 'int'],
  ['narrativeBatchSize', 'narrative_batch_size', 'int'],
  ['narrativeMaxAttempts', 'narrative_max_attempts', 'int'],
  ['narrativeMaxRecords', 'narrative_max_records', 'int'],
];

function fieldValid(value: unknown, kind: 'strings' | 'int' | 'bool' | 'string'): boolean {
  if (kind === 'strings') return Array.isArray(value) && value.every((item) => typeof item === 'string');
  if (kind === 'int') return Number.isInteger(value);
  if (kind === 'bool') return typeof value === 'boolean';
  return typeof value === 'string';
}

/** Decodes every field from either the page's camelCase keys or the backend's snake_case keys; any missing or mistyped field fails the whole object. */
export function parseZettelSettings(raw: unknown, keys: 'camel' | 'snake'): ZettelSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as JsonRecord;
  const settings: JsonRecord = {};
  for (const [camel, snake, kind] of FIELDS) {
    const value = source[keys === 'camel' ? camel : snake];
    if (!fieldValid(value, kind)) return null;
    settings[camel] = kind === 'strings' ? [...(value as string[])] : value;
  }
  return settings as unknown as ZettelSettings;
}

export function zettelSettingsBody(settings: ZettelSettings): JsonRecord {
  const body: JsonRecord = {};
  for (const [camel, snake] of FIELDS) body[snake] = settings[camel];
  return body;
}

const ints = (r: JsonRecord, keys: string[]) => keys.every((key) => Number.isInteger(r[key]));

/** `ZettelStatsData` in the page's shape. */
export function parseZettelStats(raw: unknown): JsonRecord {
  const s = asRecord(raw);
  if (!ints(s, ['collected', 'summarized', 'awaiting_summary', 'awaiting_retry', 'failed', 'awaiting_collection']) || !Array.isArray(s.by_source)) throw unreadable();
  const bySource = asArray(s.by_source).map((item) => {
    const source = asRecord(item);
    if (typeof source.kind !== 'string' || !ints(source, ['collected', 'awaiting_collection'])) throw unreadable();
    return { kind: source.kind, collected: source.collected, awaitingCollection: source.awaiting_collection };
  });
  return { collected: s.collected, summarized: s.summarized, awaitingSummary: s.awaiting_summary, awaitingRetry: s.awaiting_retry, failed: s.failed, awaitingCollection: s.awaiting_collection, bySource };
}

const nullable = (value: unknown, check: (v: unknown) => boolean) => (value === undefined || value === null ? null : check(value) ? value : undefined);

/** `NarrativeProgressData` in the page's shape. */
export function parseNarrativeProgress(raw: unknown): JsonRecord {
  const p = asRecord(raw);
  if (typeof p.active !== 'boolean' || !ints(p, ['total', 'processed', 'finalized', 'still_open', 'failed', 'remaining'])) throw unreadable();
  const etaSeconds = nullable(p.eta_seconds, (v) => typeof v === 'number');
  const lastError = nullable(p.last_error, (v) => typeof v === 'string');
  const canceling = nullable(p.canceling, (v) => typeof v === 'boolean');
  const analysisConcurrency = nullable(p.analysis_concurrency, Number.isInteger);
  const processingStrategy = nullable(p.processing_strategy, (v) => typeof v === 'string');
  if ([etaSeconds, lastError, canceling, analysisConcurrency, processingStrategy].includes(undefined)) throw unreadable();
  return { active: p.active, total: p.total, processed: p.processed, finalized: p.finalized, stillOpen: p.still_open, failed: p.failed, remaining: p.remaining, etaSeconds, lastError, canceling, analysisConcurrency, processingStrategy };
}

export interface MemoriesModelOption {
  id: string;
  displayName: string;
  isLocal: boolean;
}

/** `loadMemoriesReasoningModelOptions`: installed local reasoning models, then API models when they are on; local models sort first. */
export async function loadMemoriesModelOptions(api: SettingsPanelDeps['api']): Promise<MemoriesModelOption[]> {
  const models: MemoriesModelOption[] = [];
  try {
    const local = await api.getJson<unknown>('/models/installed');
    if (!local || typeof local !== 'object' || Array.isArray(local)) throw unreadable();
    for (const info of Object.values(local as JsonRecord)) {
      const variants = asRecord(info).variants;
      if (!variants || typeof variants !== 'object' || Array.isArray(variants)) throw unreadable();
      for (const raw of Object.values(variants as JsonRecord)) {
        const v = asRecord(raw);
        if (typeof v.model_id !== 'string' || typeof v.name !== 'string') throw unreadable();
        if (v.valid === true && Array.isArray(v.capabilities) && v.capabilities.includes('reasoning')) models.push({ id: v.model_id, displayName: v.name, isLocal: true });
      }
    }
    const remote = asRecord(await api.getJson<unknown>('/settings/api_models/reasoning'));
    if (typeof remote.api_models_enabled !== 'boolean' || !Array.isArray(remote.models)) throw unreadable();
    if (remote.api_models_enabled) {
      for (const raw of remote.models) {
        const m = asRecord(raw);
        if (typeof m.id !== 'string' || typeof m.name !== 'string' || typeof m.display_name !== 'string' || typeof m.provider !== 'string' || typeof m.is_api_model !== 'boolean') throw unreadable();
        models.push({ id: m.id, displayName: m.display_name, isLocal: false });
      }
    }
  } catch {
    // Swift keeps whatever loaded before the failure.
  }
  return models.sort((a, b) => (a.isLocal !== b.isLocal ? (a.isLocal ? -1 : 1) : a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : 0));
}

/** Port of `SettingsShellWindowController+MemoriesSettings`. */
export class MemoriesSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private settings: ZettelSettings | null = null;
  private models: MemoriesModelOption[] = [];
  private loadGeneration = 0;

  constructor(private readonly deps: SettingsPanelDeps) {}

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private result(requestId: string, status: 'success' | 'error', message: string | null): void {
    this.send({ type: 'intentResult', requestId, status, message });
  }

  private async stats(): Promise<JsonRecord | null> {
    try {
      return parseZettelStats(await this.deps.api.getJson<unknown>('/settings/zettel/stats'));
    } catch {
      return null;
    }
  }

  private async progress(): Promise<JsonRecord | null> {
    try {
      return parseNarrativeProgress(await this.deps.api.getJson<unknown>('/settings/zettel/narrative/progress'));
    } catch {
      return null;
    }
  }

  private snapshot(settings: ZettelSettings, stats: JsonRecord | null): void {
    this.send({ type: 'snapshot', settings, stats, availableModels: this.models });
  }

  private async saveSettings(settings: ZettelSettings): Promise<ZettelSettings> {
    const response = asRecord(await this.deps.api.putJson<unknown>('/settings/zettel', zettelSettingsBody(settings)));
    const updated = parseZettelSettings(response.updated_settings, 'snake');
    if (!updated) throw unreadable();
    return updated;
  }

  /** Every run endpoint answers `{status, message}`; a missing message falls back to the Swift default. */
  private async run(path: string): Promise<string | null> {
    const response = asRecord(await this.deps.api.postJson<unknown>(path, {}, 120_000));
    if ((response.status ?? null) !== null && typeof response.status !== 'string') throw unreadable();
    if ((response.message ?? null) !== null && typeof response.message !== 'string') throw unreadable();
    return typeof response.message === 'string' ? response.message : null;
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    this.loadGeneration += 1;
    const generation = this.loadGeneration;
    try {
      const settings = parseZettelSettings(asRecord(await this.deps.api.getJson<unknown>('/settings/zettel')).settings, 'snake');
      if (!settings) throw unreadable();
      if (this.models.length === 0) this.models = await loadMemoriesModelOptions(this.deps.api);
      const stats = await this.stats();
      const progress = await this.progress();
      if (generation !== this.loadGeneration) return;
      this.settings = settings;
      this.send({ type: 'init', protocolVersion: 1, settings, stats, narrativeProgress: progress, availableModels: this.models });
    } catch {
      if (generation !== this.loadGeneration) return;
      this.send({ type: 'loadError', message: 'Failed to load Memories settings.' });
    }
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('MEMORIES_SETTINGS', type || 'unknown');
    switch (type) {
      case 'requestUpdateSettings': {
        const fields = parseZettelSettings(body.settings, 'camel');
        if (!fields) return logMalformed('MEMORIES_SETTINGS', type);
        return this.update(requestId, fields);
      }
      case 'requestCollectNow':
        return this.runPass(requestId, '/settings/zettel/carding/run-now', 'Collection pass completed.', 'Error: failed to collect now');
      case 'requestSummarizeNow':
        return this.summarizeNow(requestId);
      case 'requestRetryFailedSummaries':
        return this.runPass(requestId, '/settings/zettel/narrative/retry-failed', 'Unfinished entries reset. Start summarization when ready.', 'Error: failed to retry summaries');
      case 'requestCancelSummarize':
        try {
          const message = await this.run('/settings/zettel/narrative/cancel');
          return this.result(requestId, 'success', message ?? 'Stopping summaries after items in progress.');
        } catch {
          return this.result(requestId, 'error', 'Error: failed to stop summaries');
        }
      case 'requestRefreshStats':
        return this.refreshStats(requestId);
      case 'requestNarrativeProgress': {
        const progress = await this.progress();
        if (progress) this.send({ type: 'progress', requestId, narrativeProgress: progress });
        return;
      }
      default:
        logMalformed('MEMORIES_SETTINGS', type || 'unknown');
    }
  }

  private async update(requestId: string, fields: ZettelSettings): Promise<void> {
    this.loadGeneration += 1;
    if (!this.settings) return this.result(requestId, 'error', NOT_LOADED);
    if (fields.narrativeModel !== '' && !this.models.some((model) => model.id === fields.narrativeModel)) return this.result(requestId, 'error', 'The selected evaluator model is unavailable.');
    try {
      const updated = await this.saveSettings(fields);
      this.settings = updated;
      this.snapshot(updated, await this.stats());
      this.result(requestId, 'success', null);
    } catch {
      this.result(requestId, 'error', 'Error: failed to save Memories settings');
    }
  }

  private async runPass(requestId: string, path: string, fallback: string, failure: string): Promise<void> {
    this.loadGeneration += 1;
    const settings = this.settings;
    if (!settings) return this.result(requestId, 'error', NOT_LOADED);
    try {
      const message = await this.run(path);
      this.snapshot(settings, await this.stats());
      this.result(requestId, 'success', message ?? fallback);
    } catch {
      this.result(requestId, 'error', failure);
    }
  }

  /** Re-saves the current settings first, so a just-typed Items-per-run value cannot race its own save and start an uncapped run. */
  private async summarizeNow(requestId: string): Promise<void> {
    this.loadGeneration += 1;
    const settings = this.settings;
    if (!settings) return this.result(requestId, 'error', NOT_LOADED);
    try {
      const updated = await this.saveSettings(settings);
      this.settings = updated;
      const message = await this.run('/settings/zettel/narrative/run-now');
      this.snapshot(updated, await this.stats());
      this.result(requestId, 'success', message ?? 'Summaries started.');
    } catch {
      this.result(requestId, 'error', 'Error: failed to generate summaries');
    }
  }

  private async refreshStats(requestId: string): Promise<void> {
    this.loadGeneration += 1;
    const settings = this.settings;
    if (!settings) return this.result(requestId, 'error', NOT_LOADED);
    try {
      const stats = parseZettelStats(await this.deps.api.getJson<unknown>('/settings/zettel/stats'));
      this.snapshot(settings, stats);
      this.result(requestId, 'success', null);
    } catch {
      this.result(requestId, 'error', 'Failed to refresh counts.');
    }
  }
}
