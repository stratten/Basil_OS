import type { BackendApiClient } from '../backend/backendApiClient';
import { asArray, asRecord, type JsonRecord } from './settingsPanelKit';
import { parseLocalReasoningModels, type ReasoningDefaultsModelInfo } from './reasoningDefaultsModel';

/** `MemoryIntelligenceSettingsDTO`, which both the Personal Context and Skills tabs edit. */
export interface MemoryIntelligenceSettings {
  memoryAfterTaskEnabled: boolean;
  memoryDailyEnabled: boolean;
  memoryDailyTimeLocal: string;
  memoryProcessingModel: string | null;
  skillAfterTaskEnabled: boolean;
  skillDailyEnabled: boolean;
  skillDailyTimeLocal: string;
  skillProcessingModel: string | null;
  skillReconciliationMinInstances: number;
}

const unreadable = () => new Error('Basil returned settings that could not be read.');

function nullableString(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : undefined;
}

/** Decodes the snake_case settings object; every field but the two model ids is required. */
export function parseMemoryIntelligenceSettings(raw: unknown): MemoryIntelligenceSettings {
  const s = asRecord(raw);
  const memoryModel = nullableString(s.memory_processing_model);
  const skillModel = nullableString(s.skill_processing_model);
  if (
    typeof s.memory_after_task_enabled !== 'boolean' ||
    typeof s.memory_daily_enabled !== 'boolean' ||
    typeof s.memory_daily_time_local !== 'string' ||
    typeof s.skill_after_task_enabled !== 'boolean' ||
    typeof s.skill_daily_enabled !== 'boolean' ||
    typeof s.skill_daily_time_local !== 'string' ||
    typeof s.skill_reconciliation_min_instances !== 'number' ||
    !Number.isInteger(s.skill_reconciliation_min_instances) ||
    memoryModel === undefined ||
    skillModel === undefined
  ) {
    throw unreadable();
  }
  return {
    memoryAfterTaskEnabled: s.memory_after_task_enabled,
    memoryDailyEnabled: s.memory_daily_enabled,
    memoryDailyTimeLocal: s.memory_daily_time_local,
    memoryProcessingModel: memoryModel,
    skillAfterTaskEnabled: s.skill_after_task_enabled,
    skillDailyEnabled: s.skill_daily_enabled,
    skillDailyTimeLocal: s.skill_daily_time_local,
    skillProcessingModel: skillModel,
    skillReconciliationMinInstances: s.skill_reconciliation_min_instances,
  };
}

export function memoryIntelligenceSettingsBody(settings: MemoryIntelligenceSettings): JsonRecord {
  return {
    memory_after_task_enabled: settings.memoryAfterTaskEnabled,
    memory_daily_enabled: settings.memoryDailyEnabled,
    memory_daily_time_local: settings.memoryDailyTimeLocal,
    memory_processing_model: settings.memoryProcessingModel,
    skill_after_task_enabled: settings.skillAfterTaskEnabled,
    skill_daily_enabled: settings.skillDailyEnabled,
    skill_daily_time_local: settings.skillDailyTimeLocal,
    skill_processing_model: settings.skillProcessingModel,
    skill_reconciliation_min_instances: settings.skillReconciliationMinInstances,
  };
}

export async function getMemoryIntelligenceSettings(api: BackendApiClient): Promise<MemoryIntelligenceSettings> {
  return parseMemoryIntelligenceSettings(asRecord(await api.getJson<unknown>('/settings/memory-intelligence')).settings);
}

/** A PUT of `body`, which may be the whole settings object or one field; the backend answers with the saved settings. */
export async function putMemoryIntelligenceSettings(api: BackendApiClient, body: JsonRecord): Promise<MemoryIntelligenceSettings> {
  const response = asRecord(await api.putJson<unknown>('/settings/memory-intelligence', body));
  if (typeof response.status !== 'string') throw unreadable();
  return parseMemoryIntelligenceSettings(response.updated_settings);
}

/** `MemoryRunNowDTO`. */
export interface MemoryRunResult {
  memoryProposalsAdded: number;
  skillCandidatesAdded: number;
  errors: string[];
}

export async function runMemoryIntelligenceNow(api: BackendApiClient): Promise<MemoryRunResult> {
  const r = asRecord(await api.postJson<unknown>('/memory/run-now', undefined, 600_000));
  const errors = asArray(r.errors);
  if (typeof r.memory_proposals_added !== 'number' || typeof r.skill_candidates_added !== 'number' || !Array.isArray(r.errors) || !errors.every((e) => typeof e === 'string')) throw unreadable();
  return { memoryProposalsAdded: r.memory_proposals_added, skillCandidatesAdded: r.skill_candidates_added, errors: errors as string[] };
}

export function memoryRunSummary(result: MemoryRunResult): string {
  return `Added ${result.memoryProposalsAdded} memory proposal(s) and ${result.skillCandidatesAdded} skill candidate(s).`;
}

function compareDisplayNames(left: ReasoningDefaultsModelInfo, right: ReasoningDefaultsModelInfo): number {
  if (left.displayName === right.displayName) return 0;
  return left.displayName < right.displayName ? -1 : 1;
}

/** `loadMemoryReasoningModelOptions`: local reasoning models plus, when API models are on, every model the API list offers; any failure keeps what loaded so far. */
export async function loadMemoryReasoningModelOptions(api: BackendApiClient): Promise<ReasoningDefaultsModelInfo[]> {
  const options: ReasoningDefaultsModelInfo[] = [];
  try {
    options.push(...parseLocalReasoningModels(await api.getJson<unknown>('/models/installed')));
    const response = asRecord(await api.getJson<unknown>('/settings/api_models/reasoning'));
    if (response.api_models_enabled === true) {
      for (const item of asArray(response.models)) {
        const m = asRecord(item);
        if (typeof m.id !== 'string' || typeof m.name !== 'string' || typeof m.display_name !== 'string' || typeof m.provider !== 'string' || typeof m.is_api_model !== 'boolean') continue;
        options.push({ id: m.id, name: m.name, displayName: m.display_name, provider: m.provider, isApiModel: m.is_api_model });
      }
    }
  } catch {
    return options.sort(compareDisplayNames);
  }
  return options.sort(compareDisplayNames);
}

export function sortedByDisplayName(models: readonly ReasoningDefaultsModelInfo[]): ReasoningDefaultsModelInfo[] {
  return [...models].sort(compareDisplayNames);
}
