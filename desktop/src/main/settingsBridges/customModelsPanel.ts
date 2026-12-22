import fs from 'node:fs';
import path from 'node:path';
import { asArray, asRecord, errorMessage, logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilCustomModelsBridge';
const LOCAL_HANDLERS = new Set(['local_gguf', 'local_mlx']);
const TERMINAL_DOWNLOAD_STATUSES = new Set(['completed', 'error', 'not_found']);
const DOWNLOAD_POLL_MS = 500;
const DOWNLOAD_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const unreadable = () => new Error('Basil returned custom models that could not be read.');

/** `CustomModelConfig` as `CustomModelConfigFromAPI` decodes it, with the Swift defaults for absent fields. */
export interface CustomModel {
  modelId: string;
  displayName: string;
  handler: string;
  baseUrl: string | null;
  modelIdentifier: string | null;
  modelPath: string | null;
  downloadUrl: string | null;
  contextWindow: number;
  maxOutputTokens: number;
  requiresAuth: boolean;
  capabilities: string[];
  features: string[];
  toolRendering: string | null;
  toolCallFormat: string | null;
  serverType: string | null;
  description: string | null;
  fileSize: number | null;
  fileSizeHuman: string | null;
}

function optional<T>(value: unknown, check: (v: unknown) => boolean, fallback: T): T {
  if (value === undefined || value === null) return fallback;
  if (!check(value)) throw unreadable();
  return value as T;
}

const isString = (v: unknown) => typeof v === 'string';
const isStrings = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === 'string');

export function parseCustomModels(raw: unknown): CustomModel[] {
  const models = asRecord(raw).models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) throw unreadable();
  const parsed = Object.entries(models as JsonRecord).map(([modelId, value]): CustomModel => {
    const v = asRecord(value);
    const displayName = optional(v.display_name, isString, '');
    return {
      modelId,
      displayName: displayName || modelId,
      handler: optional(v.handler, isString, 'openai_compatible'),
      baseUrl: optional(v.base_url, isString, null),
      modelIdentifier: optional(v.model_identifier, isString, null),
      modelPath: optional(v.model_path, isString, null),
      downloadUrl: optional(v.download_url, isString, null),
      contextWindow: optional(v.context_window, Number.isInteger, 4096),
      maxOutputTokens: optional(v.max_output_tokens, Number.isInteger, 4096),
      requiresAuth: optional(v.requires_auth, (x) => typeof x === 'boolean', false),
      capabilities: optional(v.capabilities, isStrings, ['reasoning']),
      features: optional(v.features, isStrings, []),
      toolRendering: optional(v.tool_rendering, isString, null),
      toolCallFormat: optional(v.tool_call_format, isString, null),
      serverType: optional(v.server_type, isString, null),
      description: optional(v.description, isString, null),
      fileSize: optional(v.file_size, Number.isInteger, null),
      fileSizeHuman: optional(v.file_size_human, isString, null),
    };
  });
  const isLocal = (model: CustomModel) => LOCAL_HANDLERS.has(model.handler);
  return parsed.sort((a, b) => (isLocal(a) !== isLocal(b) ? (isLocal(a) ? 1 : -1) : a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' })));
}

/** `CustomModelsPayloadBuilder.makeModelSummaries`. */
export function customModelSummary(model: CustomModel, progress?: number, status?: string): JsonRecord {
  const isLocal = LOCAL_HANDLERS.has(model.handler);
  return {
    ...model,
    isLocal,
    needsDownload: isLocal && model.downloadUrl !== null && !model.modelPath,
    ...(progress !== undefined ? { downloadProgress: progress } : {}),
    ...(status !== undefined ? { downloadStatus: status } : {}),
  };
}

/** Swift's encoder omits nil optionals, so only fields with a value are sent. */
function compact(body: JsonRecord): JsonRecord {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined && value !== null));
}

const optionalStr = (value: unknown) => (typeof value === 'string' ? value : null);
const optionalInt = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null);

/** `CustomModelCreateRequest` and `CustomModelUpdateRequest`: the key name is derived, and the key value is sent only when the model requires auth. */
export function customModelRequestBody(payload: JsonRecord, modelId: string, includeCreateFields: boolean): JsonRecord {
  const requiresAuth = payload.requiresAuth === true;
  return compact({
    ...(includeCreateFields ? { model_id: modelId } : {}),
    display_name: payload.displayName,
    handler: optionalStr(payload.handler),
    base_url: optionalStr(payload.baseUrl),
    model_identifier: optionalStr(payload.modelIdentifier),
    model_path: optionalStr(payload.modelPath),
    download_url: optionalStr(payload.downloadUrl),
    context_window: optionalInt(payload.contextWindow),
    max_output_tokens: optionalInt(payload.maxOutputTokens),
    requires_auth: requiresAuth,
    api_key_name: requiresAuth ? `custom_${modelId}` : null,
    api_key: requiresAuth ? optionalStr(payload.apiKey) : null,
    capabilities: ['reasoning'],
    features: payload.features,
    tool_rendering: optionalStr(payload.toolRendering),
    tool_call_format: optionalStr(payload.toolCallFormat),
    server_type: optionalStr(payload.serverType),
    description: optionalStr(payload.description),
    ...(includeCreateFields ? { file_size: optionalInt(payload.fileSize), file_size_human: optionalStr(payload.fileSizeHuman) } : {}),
  });
}

const hfFile = (raw: unknown) => {
  const f = asRecord(raw);
  return { name: str(f.name), sizeBytes: Number.isInteger(f.size_bytes) ? f.size_bytes : null, sizeHuman: optionalStr(f.size_human) };
};

/** `sendHFProbeResult`'s event fields from the backend's snake_case probe. */
export function hfProbeEvent(raw: unknown): JsonRecord {
  const r = asRecord(raw);
  if (typeof r.repo_id !== 'string' || !Array.isArray(r.gguf_files) || !Array.isArray(r.safetensor_files)) throw unreadable();
  const metadata = r.model_metadata && typeof r.model_metadata === 'object' ? asRecord(r.model_metadata) : null;
  return {
    repoId: r.repo_id,
    ggufFiles: asArray(r.gguf_files).map(hfFile),
    modelMetadata: metadata ? { contextWindow: Number.isInteger(metadata.context_window) ? metadata.context_window : null, modelType: optionalStr(metadata.model_type), architecture: optionalStr(metadata.architecture) } : null,
    mlxRepo: r.mlx_repo === true,
    totalSizeBytes: Number.isInteger(r.total_size_bytes) ? r.total_size_bytes : null,
    totalSizeHuman: optionalStr(r.total_size_human),
    error: optionalStr(r.error),
  };
}

export function ggufMetadataEvent(raw: unknown | null): JsonRecord {
  const r = raw ? asRecord(raw) : {};
  return { success: r.success === true, contextWindow: Number.isInteger(r.context_window) ? r.context_window : null, architecture: optionalStr(r.architecture), modelName: optionalStr(r.model_name), error: optionalStr(r.error) };
}

/** `handleCustomModelsPickLocalFile`'s checks on the chosen path. */
export function localPickError(picked: string, choosesMlxFolder: boolean): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(picked);
  } catch {
    return choosesMlxFolder ? 'Selected folder does not exist.' : 'Selected file does not exist.';
  }
  try {
    fs.accessSync(picked, fs.constants.R_OK);
  } catch {
    return choosesMlxFolder ? 'Selected folder is not readable. Check folder permissions.' : 'Selected file is not readable. Check file permissions.';
  }
  if (choosesMlxFolder) return stat.isDirectory() ? null : 'Selected item is not a folder.';
  return path.extname(picked).toLowerCase() === '.gguf' ? null : 'Selected file is not a GGUF file.';
}

export interface CustomModelsPanelDeps extends SettingsPanelDeps {
  pickLocalPath: (choosesMlxFolder: boolean) => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
}

/** Port of `SettingsShellWindowController+CustomModelsSettings` and `CustomModelsViewModel`. */
export class CustomModelsSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private models: CustomModel[] = [];
  private isLoading = false;
  private readonly downloadProgress = new Map<string, number>();
  private readonly downloadStatus = new Map<string, string>();
  private loadGeneration = 0;

  constructor(private readonly deps: CustomModelsPanelDeps) {}

  private readonly sleep = (ms: number) => (this.deps.sleep ? this.deps.sleep(ms) : new Promise<void>((resolve) => setTimeout(resolve, ms)));

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    return {
      type,
      ...(type === 'init' ? { protocolVersion: 1 } : {}),
      isLoading: this.isLoading,
      models: this.models.map((model) => customModelSummary(model, this.downloadProgress.get(model.modelId), this.downloadStatus.get(model.modelId))),
    };
  }

  private result(requestId: string, succeeded: boolean, message?: string | null): void {
    this.send({ type: 'intentResult', requestId, status: succeeded ? 'success' : 'error', ...(message ? { message } : {}) });
  }

  /** `loadModels`: returns the load error, if any. */
  private async loadModels(): Promise<string | null> {
    this.isLoading = true;
    try {
      this.models = parseCustomModels(await this.deps.api.getJson<unknown>('/models/custom'));
      return null;
    } catch (error) {
      return errorMessage(error, 'Failed to load custom models.');
    } finally {
      this.isLoading = false;
    }
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    this.loadGeneration += 1;
    const generation = this.loadGeneration;
    const error = await this.loadModels();
    if (generation !== this.loadGeneration) return;
    if (error) return this.send({ type: 'loadError', message: error });
    this.send(this.stateEvent('init'));
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('CUSTOM_MODELS', type || 'unknown');
    switch (type) {
      case 'requestCreateModel':
        return this.create(requestId, body);
      case 'requestUpdateModel':
        if (typeof body.modelId !== 'string') return logMalformed('CUSTOM_MODELS', type);
        return this.update(requestId, body.modelId, body);
      case 'requestDeleteModel':
        if (typeof body.modelId !== 'string' || typeof body.deleteFiles !== 'boolean' || typeof body.clearHFCache !== 'boolean') return logMalformed('CUSTOM_MODELS', type);
        return this.delete(requestId, body.modelId, body.deleteFiles, body.clearHFCache);
      case 'requestDownloadModel':
        if (typeof body.modelId !== 'string' || typeof body.filename !== 'string') return logMalformed('CUSTOM_MODELS', type);
        return this.download(requestId, body.modelId, body.filename);
      case 'requestTestConnection':
        return this.testConnection(requestId, body);
      case 'requestProbeHFRepo':
        if (typeof body.url !== 'string') return logMalformed('CUSTOM_MODELS', type);
        return this.probe(requestId, body.url);
      case 'requestFetchGGUFMetadata':
        if (typeof body.repoId !== 'string' || typeof body.filename !== 'string') return logMalformed('CUSTOM_MODELS', type);
        return this.metadata(requestId, '/models/custom/gguf-metadata', { repo_id: body.repoId, filename: body.filename });
      case 'requestFetchLocalGGUFMetadata':
        if (typeof body.filePath !== 'string') return logMalformed('CUSTOM_MODELS', type);
        return this.metadata(requestId, `/models/custom/local-gguf-metadata?file_path=${encodeURIComponent(body.filePath)}`, {});
      case 'requestPickLocalFile':
        return this.pickLocalFile(requestId, body.kind === 'mlxFolder');
      default:
        logMalformed('CUSTOM_MODELS', type);
    }
  }

  private async finish(requestId: string, actionError: string | null, succeeded: boolean, fallback: string): Promise<void> {
    await this.loadModels();
    this.send(this.stateEvent('snapshot'));
    this.result(requestId, succeeded && actionError === null, succeeded && actionError === null ? null : actionError ?? fallback);
  }

  private async create(requestId: string, payload: JsonRecord): Promise<void> {
    const modelId = payload.modelId;
    const valid = typeof modelId === 'string' && modelId !== '' && typeof payload.displayName === 'string' && typeof payload.handler === 'string' && typeof payload.contextWindow === 'number' && typeof payload.maxOutputTokens === 'number' && typeof payload.requiresAuth === 'boolean' && isStrings(payload.features);
    if (!valid) return this.result(requestId, false, 'Malformed create-model request.');
    let actionError: string | null = null;
    try {
      await this.deps.api.postJson('/models/custom', customModelRequestBody(payload, modelId as string, true), 60_000);
    } catch (error) {
      actionError = errorMessage(error, 'Failed to create the model.');
    }
    await this.finish(requestId, actionError, true, 'Failed to create the model.');
  }

  private async update(requestId: string, modelId: string, payload: JsonRecord): Promise<void> {
    const valid = typeof payload.displayName === 'string' && typeof payload.contextWindow === 'number' && typeof payload.maxOutputTokens === 'number' && typeof payload.requiresAuth === 'boolean' && isStrings(payload.features);
    if (!valid) return this.result(requestId, false, 'Malformed update-model request.');
    let actionError: string | null = null;
    try {
      await this.deps.api.putJson(`/models/custom/${encodeURIComponent(modelId)}`, customModelRequestBody(payload, modelId, false), 60_000);
    } catch (error) {
      actionError = errorMessage(error, 'Failed to update the model.');
    }
    await this.finish(requestId, actionError, true, 'Failed to update the model.');
  }

  private async delete(requestId: string, modelId: string, deleteFiles: boolean, clearHFCache: boolean): Promise<void> {
    let actionError: string | null = null;
    try {
      await this.deps.api.deleteJson(`/models/custom/${encodeURIComponent(modelId)}?delete_files=${deleteFiles}&clear_hf_cache=${clearHFCache}`, 60_000);
    } catch (error) {
      actionError = errorMessage(error, 'Failed to delete the model.');
    }
    await this.loadModels();
    this.send(this.stateEvent('snapshot'));
    const succeeded = actionError === null && !this.models.some((model) => model.modelId === modelId);
    this.result(requestId, succeeded, succeeded ? null : actionError ?? 'Failed to delete the model.');
  }

  private emitProgress(modelId: string): void {
    this.send({ type: 'downloadProgress', modelId, progress: this.downloadProgress.get(modelId) ?? 0, status: this.downloadStatus.get(modelId) ?? 'downloading' });
  }

  private async download(requestId: string, modelId: string, filename: string): Promise<void> {
    const polling = { active: true };
    void this.pollDownload(modelId, polling);
    let actionError: string | null = null;
    let succeeded = false;
    try {
      const response = asRecord(await this.deps.api.postJson<unknown>(`/models/custom/${encodeURIComponent(modelId)}/download`, { filename }, DOWNLOAD_TIMEOUT_MS));
      if (typeof response.success !== 'boolean' || typeof response.message !== 'string') throw unreadable();
      succeeded = response.success;
      if (!succeeded) actionError = optionalStr(response.error) ?? response.message;
    } catch (error) {
      actionError = errorMessage(error, 'Download failed.');
    }
    polling.active = false;
    this.downloadProgress.delete(modelId);
    this.downloadStatus.delete(modelId);
    await this.loadModels();
    this.send(this.stateEvent('snapshot'));
    this.result(requestId, succeeded, succeeded ? null : actionError ?? 'Download failed.');
  }

  /** `pollDownloadProgress`: every 500 ms until the download ends; each change is pushed as a `downloadProgress` event. */
  private async pollDownload(modelId: string, polling: { active: boolean }): Promise<void> {
    while (polling.active) {
      try {
        const response = asRecord(await this.deps.api.getJson<unknown>(`/models/custom/${encodeURIComponent(modelId)}/download/progress`, 5_000));
        if (!polling.active) return;
        if (typeof response.progress === 'number' && typeof response.status === 'string') {
          const changed = this.downloadProgress.get(modelId) !== response.progress || this.downloadStatus.get(modelId) !== response.status;
          this.downloadProgress.set(modelId, response.progress);
          this.downloadStatus.set(modelId, response.status);
          if (changed) this.emitProgress(modelId);
          if (TERMINAL_DOWNLOAD_STATUSES.has(response.status)) return;
        }
      } catch {
        // A failed poll retries on the next tick.
      }
      await this.sleep(DOWNLOAD_POLL_MS);
    }
  }

  private async testConnection(requestId: string, payload: JsonRecord): Promise<void> {
    const send = (success: boolean, message: string) => this.send({ type: 'connectionTestResult', requestId, success, message });
    if (typeof payload.handler !== 'string' || typeof payload.baseUrl !== 'string' || typeof payload.modelIdentifier !== 'string') return send(false, 'Malformed connection-test request.');
    const apiKey = optionalStr(payload.apiKey);
    try {
      const response = asRecord(await this.deps.api.postJson<unknown>('/models/custom/connection-test', compact({ handler: payload.handler, base_url: payload.baseUrl, model_identifier: payload.modelIdentifier, requires_auth: apiKey !== null && apiKey !== '', api_key: apiKey }), 60_000));
      if (typeof response.success !== 'boolean' || typeof response.message !== 'string') throw unreadable();
      send(response.success, response.message);
    } catch (error) {
      send(false, errorMessage(error, 'The connection test failed.'));
    }
  }

  private async probe(requestId: string, url: string): Promise<void> {
    try {
      this.send({ type: 'hfProbeResult', requestId, ...hfProbeEvent(await this.deps.api.postJson<unknown>('/models/custom/probe-hf-repo', { url }, 60_000)) });
    } catch (error) {
      this.send({ type: 'hfProbeResult', requestId, repoId: '', ggufFiles: [], modelMetadata: null, mlxRepo: false, totalSizeBytes: null, totalSizeHuman: null, error: errorMessage(error, 'The repository could not be read.') });
    }
  }

  private async metadata(requestId: string, routePath: string, body: JsonRecord): Promise<void> {
    let response: unknown = null;
    try {
      response = await this.deps.api.postJson<unknown>(routePath, body, 60_000);
      if (typeof asRecord(response).success !== 'boolean') response = null;
    } catch {
      response = null;
    }
    this.send({ type: 'ggufMetadataResult', requestId, ...ggufMetadataEvent(response) });
  }

  private async pickLocalFile(requestId: string, choosesMlxFolder: boolean): Promise<void> {
    const picked = await this.deps.pickLocalPath(choosesMlxFolder);
    if (!picked) return;
    const error = localPickError(picked, choosesMlxFolder);
    if (error) return this.send({ type: 'localFilePickError', requestId, message: error });
    this.send({ type: 'localFilePicked', requestId, path: picked });
  }
}
