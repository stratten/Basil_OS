import { asRecord, type JsonRecord } from './settingsPanelKit';

export type ModelCapability = 'reasoning' | 'vision' | 'transcription';

export type ModelStatus =
  | { kind: 'available'; path: string }
  | { kind: 'downloadable' }
  | { kind: 'downloading'; progress: number }
  | { kind: 'error'; message: string };

/** `ModelDownloadInfo`. */
export interface ModelInfo {
  id: string;
  modelType: string;
  variantId: string;
  name: string;
  capabilities: ModelCapability[];
  status: ModelStatus;
  size: number | null;
  handler: string | null;
  speedRating: number | null;
  accuracyRating: number | null;
  recommendedRam: string | null;
}

export type ModelGroups = Map<string, ModelInfo[]>;

export const LOCAL_VISION_FALLBACK_MODEL_ID = 'Qwen-qwen3vl-8b-instruct-q4km';
const PREFERRED_PROVIDER_ORDER = ['Qwen', 'Mistral', 'Anthropic'];
const unreadable = () => new Error('Basil returned a model list that could not be read.');

/** `CapabilityValue.toModelCapabilityType`: 3 is reasoning, 4 is transcription, and a string must name a capability. */
function capabilityOf(value: unknown): ModelCapability | null | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value === 3 ? 'reasoning' : value === 4 ? 'transcription' : null;
  if (typeof value === 'string') return value === 'reasoning' || value === 'vision' || value === 'transcription' ? value : null;
  return undefined;
}

/** The registry's size string in decimal bytes: "4.5GB", "800MB", or a plain byte count. */
export function parseModelSize(raw: string): number | null {
  const size = raw.toLowerCase();
  const scaled = (suffix: string, factor: number) => {
    const value = Number(size.replaceAll(suffix, ''));
    return size.replaceAll(suffix, '').trim() !== '' && Number.isFinite(value) ? Math.trunc(value * factor) : null;
  };
  if (size.endsWith('gb')) return scaled('gb', 1e9);
  if (size.endsWith('mb')) return scaled('mb', 1e6);
  return /^[+-]?\d+$/.test(size) ? Number(size) : null;
}

const optionalString = (value: unknown): string | null | undefined => (value === undefined || value === null ? null : typeof value === 'string' ? value : undefined);
const optionalInt = (value: unknown): number | null | undefined => (value === undefined || value === null ? null : Number.isInteger(value) ? (value as number) : undefined);

/** `loadModels`' decode of `/models/available`: any malformed provider or variant fails the whole list, as the Swift decoder does. */
export function parseAvailableModels(raw: unknown): ModelGroups {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw unreadable();
  const groups: ModelGroups = new Map();
  for (const [provider, providerValue] of Object.entries(raw as JsonRecord)) {
    const variants = asRecord(providerValue).variants;
    if (!variants || typeof variants !== 'object' || Array.isArray(variants)) throw unreadable();
    const models: ModelInfo[] = [];
    for (const [variantKey, variantValue] of Object.entries(variants as JsonRecord)) {
      const v = asRecord(variantValue);
      if (typeof v.name !== 'string' || typeof v.size !== 'string') throw unreadable();
      const rawCapabilities = v.capabilities ?? [];
      if (!Array.isArray(rawCapabilities)) throw unreadable();
      const capabilities: ModelCapability[] = [];
      for (const item of rawCapabilities) {
        const capability = capabilityOf(item);
        if (capability === undefined) throw unreadable();
        if (capability) capabilities.push(capability);
      }
      const handler = optionalString(v.handler);
      const recommendedRam = optionalString(v.recommended_ram);
      const path = optionalString(v.path);
      const speedRating = optionalInt(v.speed_rating);
      const accuracyRating = optionalInt(v.accuracy_rating);
      if (handler === undefined || recommendedRam === undefined || path === undefined || speedRating === undefined || accuracyRating === undefined) throw unreadable();
      if (v.valid !== undefined && v.valid !== null && typeof v.valid !== 'boolean') throw unreadable();
      models.push({
        id: `${provider}-${variantKey}`,
        modelType: provider,
        variantId: variantKey,
        name: v.name,
        capabilities,
        status: v.valid === true && path !== null ? { kind: 'available', path } : { kind: 'downloadable' },
        size: parseModelSize(v.size),
        handler,
        speedRating,
        accuracyRating,
        recommendedRam,
      });
    }
    if (models.length > 0) groups.set(provider, models.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
  }
  return groups;
}

export function sortedGroupKeys(keys: Iterable<string>): string[] {
  const rank = (key: string) => {
    const index = PREFERRED_PROVIDER_ORDER.indexOf(key);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...keys].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

export function formatTag(handler: string | null): string | null {
  return handler === 'mlx' ? 'MLX' : handler === 'llama_cpp' ? 'GGUF' : null;
}

/** `ModelsSettingsPayloadBuilder.makeModelWireItem`. */
export function modelWireItem(model: ModelInfo, progress: ReadonlyMap<string, number>, metadata: ReadonlyMap<string, JsonRecord>): JsonRecord {
  const item: JsonRecord = {
    id: model.id,
    modelType: model.modelType,
    variantId: model.variantId,
    name: model.name,
    capabilities: model.capabilities,
    size: model.size,
  };
  const tag = formatTag(model.handler);
  if (tag) item.format = tag;
  if (model.speedRating !== null) item.speedRating = model.speedRating;
  if (model.accuracyRating !== null) item.accuracyRating = model.accuracyRating;
  const ram = model.recommendedRam?.trim();
  if (ram) item.recommendedRam = ram;
  const live = progress.get(model.id);
  if (live !== undefined) {
    item.statusKind = 'downloading';
    item.progress = live;
  } else if (model.status.kind === 'downloading') {
    item.statusKind = 'downloading';
    item.progress = model.status.progress;
  } else if (model.status.kind === 'error') {
    item.statusKind = 'error';
    item.errorMessage = model.status.message;
  } else {
    item.statusKind = model.status.kind;
  }
  const meta = metadata.get(model.id);
  if (meta) {
    if (Number.isInteger(meta.total_downloaded)) item.totalDownloaded = meta.total_downloaded;
    if (Number.isInteger(meta.total_size)) item.totalSize = meta.total_size;
    if (typeof meta.message === 'string' && meta.message.trim()) item.statusMessage = meta.message;
    if (typeof meta.current_file === 'string' && meta.current_file) item.currentFile = meta.current_file;
    if (Number.isInteger(meta.files_completed)) item.filesCompleted = meta.files_completed;
    if (Number.isInteger(meta.total_files)) item.totalFiles = meta.total_files;
  }
  return item;
}

/** `makeCapabilityGroups`. */
export function capabilityGroups(groups: ModelGroups, capability: ModelCapability, progress: ReadonlyMap<string, number>, metadata: ReadonlyMap<string, JsonRecord>): JsonRecord[] {
  const filtered = new Map<string, ModelInfo[]>();
  for (const [provider, models] of groups) {
    const matching = models.filter((model) => model.capabilities.includes(capability));
    if (matching.length > 0) filtered.set(provider, matching);
  }
  return sortedGroupKeys(filtered.keys()).map((provider) => ({ provider, models: (filtered.get(provider) ?? []).map((model) => modelWireItem(model, progress, metadata)) }));
}

/** `progressMetadata(from:status:)`. */
export function progressMetadata(dict: JsonRecord, status: string): JsonRecord {
  const metadata: JsonRecord = { status };
  for (const key of ['total_downloaded', 'total_size', 'message', 'current_file', 'current_file_percent', 'files_completed', 'total_files']) {
    if (dict[key] !== undefined && dict[key] !== null) metadata[key] = dict[key];
  }
  return metadata;
}

/** `ModelsSettingsAlertFactory.informativeText`; sizes use Finder's decimal file units. */
export function deleteModelInformativeText(size: number | null): string {
  const sentences = ['Model files will be removed from disk.'];
  if (size !== null) sentences.push(`This will free up approximately ${formatFileSize(size)}.`);
  sentences.push('The HuggingFace cache at ~/.cache/huggingface/ will also be cleared, which frees additional disk space but means re-downloading if you add this model again later.');
  return sentences.join(' ');
}

/** `ByteCountFormatter` with `.file`: decimal units, whole numbers below a megabyte, one decimal place above, like "4.5 GB". */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return 'Zero KB';
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const text = unit <= 0 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${text} ${units[unit]}`;
}
