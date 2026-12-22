import type { BackendApiClient } from '../backend/backendApiClient';

/** Port of `ModelServiceInfo` from the original Swift host's reasoning models. */
export interface ReasoningModelInfo {
  id: string;
  name: string;
  displayName: string;
  provider: string;
  isApiModel: boolean;
}

export interface ReasoningModelSettings {
  reasoningModel: string;
  useApiModels: boolean;
}

export interface ReasoningModelCatalog {
  models: ReasoningModelInfo[];
  settings: ReasoningModelSettings | null;
  recommendedModelId: string | null;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {};
}

/** Reads a key the backend may send in snake case or camel case; Swift decodes with `convertFromSnakeCase`, which accepts both. */
function read(record: JsonRecord, camelKey: string): unknown {
  if (camelKey in record) return record[camelKey];
  const snakeKey = camelKey.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  return record[snakeKey];
}

export function parseModelSettings(raw: unknown): ReasoningModelSettings | null {
  const settings = asRecord(asRecord(raw).settings);
  const reasoningModel = read(settings, 'reasoningModel');
  const useApiModels = read(settings, 'useApiModels');
  if (typeof reasoningModel !== 'string' || typeof useApiModels !== 'boolean') return null;
  return { reasoningModel, useApiModels };
}

/** Local models from `/models/installed`: every valid variant with the `reasoning` capability, keyed by its canonical `model_id`. */
export function parseInstalledReasoningModels(raw: unknown): ReasoningModelInfo[] {
  const models: ReasoningModelInfo[] = [];
  for (const [modelType, typeInfo] of Object.entries(asRecord(raw))) {
    for (const variant of Object.values(asRecord(asRecord(typeInfo).variants))) {
      const entry = asRecord(variant);
      const modelId = read(entry, 'modelId');
      const name = entry.name;
      const capabilities = entry.capabilities;
      if (
        typeof modelId === 'string' &&
        typeof name === 'string' &&
        entry.valid === true &&
        Array.isArray(capabilities) &&
        capabilities.includes('reasoning')
      ) {
        models.push({ id: modelId, name, displayName: name, provider: modelType, isApiModel: false });
      }
    }
  }
  return models;
}

export function parseApiReasoningModels(raw: unknown): ReasoningModelInfo[] {
  const list = asRecord(raw).models;
  if (!Array.isArray(list)) return [];
  const models: ReasoningModelInfo[] = [];
  for (const item of list) {
    const entry = asRecord(item);
    const id = entry.id;
    const name = entry.name;
    const displayName = read(entry, 'displayName');
    const provider = entry.provider;
    const isApiModel = read(entry, 'isApiModel');
    if (
      typeof id === 'string' &&
      typeof name === 'string' &&
      typeof displayName === 'string' &&
      typeof provider === 'string' &&
      typeof isApiModel === 'boolean'
    ) {
      models.push({ id, name, displayName, provider, isApiModel });
    }
  }
  return models;
}

/** Port of `ModelServiceInfo.getRecommendedModelId`. */
export function recommendedModelId(
  settings: ReasoningModelSettings,
  models: readonly ReasoningModelInfo[],
): string | null {
  const byId = models.find((model) => model.id === settings.reasoningModel);
  if (byId) return byId.id;
  const byName = models.find((model) => model.displayName === settings.reasoningModel);
  if (byName) return byName.id;
  const preferred = models.find((model) => model.isApiModel === settings.useApiModels);
  return preferred?.id ?? models[0]?.id ?? null;
}

function sortByProviderThenName(models: ReasoningModelInfo[]): ReasoningModelInfo[] {
  return [...models].sort((a, b) =>
    a.provider === b.provider ? a.displayName.localeCompare(b.displayName) : a.provider.localeCompare(b.provider),
  );
}

/** Port of `ModelServiceInfo.loadAvailableModels` + `loadModelSettings`. A failure yields an empty list and no selection, so the backend's default model applies, as in Swift. */
export async function loadReasoningModelCatalog(api: BackendApiClient): Promise<ReasoningModelCatalog> {
  try {
    const settings = parseModelSettings(await api.getJson<unknown>('/settings/models'));
    if (!settings) return { models: [], settings: null, recommendedModelId: null };
    const local = parseInstalledReasoningModels(await api.getJson<unknown>('/models/installed'));
    const remote = settings.useApiModels
      ? parseApiReasoningModels(await api.getJson<unknown>('/settings/api_models/reasoning'))
      : [];
    const models = sortByProviderThenName([...local, ...remote]);
    return { models, settings, recommendedModelId: recommendedModelId(settings, models) };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[BasilDesktop] Failed to load reasoning models:', err instanceof Error ? err.message : String(err));
    return { models: [], settings: null, recommendedModelId: null };
  }
}
