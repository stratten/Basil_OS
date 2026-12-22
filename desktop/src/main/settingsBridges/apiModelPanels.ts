import { asArray, asRecord, bool, errorMessage, httpStatusOf, intentResult, logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const CLOUD_BRIDGE = 'basilCloudTranscriptionBridge';
const TRANSCRIPTION_API_BRIDGE = 'basilTranscriptionApiModelsBridge';
const REASONING_API_BRIDGE = 'basilReasoningApiModelsBridge';

const CLOUD_PROVIDERS = new Set(['deepgram', 'assemblyai']);
const CLOUD_CONNECTIONS = new Set(['own_key', 'basil_account']);

/** `CloudTranscriptionIntentParser.settingsPatch`: the patch the backend accepts, or null when the page sent a key or value it should not. */
export function cloudSettingsPatch(raw: unknown): JsonRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const patch: JsonRecord = {};
  for (const [key, value] of Object.entries(raw as JsonRecord)) {
    if (key === 'enabled' || key === 'acknowledge_disclosure') {
      if (typeof value !== 'boolean') return null;
      patch[key] = value;
    } else if (key === 'provider') {
      if (typeof value !== 'string' || !CLOUD_PROVIDERS.has(value)) return null;
      patch[key] = value;
    } else if (key === 'connection') {
      if (typeof value !== 'string' || !CLOUD_CONNECTIONS.has(value)) return null;
      patch[key] = value;
    } else {
      return null;
    }
  }
  return patch;
}

function cloudProvider(raw: unknown): string | null {
  return typeof raw === 'string' && CLOUD_PROVIDERS.has(raw) ? raw : null;
}

/** `CloudTranscriptionOutcome.decode`. */
export function cloudOutcome(status: number, data: unknown): { ok: true; object: JsonRecord } | { ok: false; message: string } {
  const object = data && typeof data === 'object' && !Array.isArray(data) ? (data as JsonRecord) : null;
  if (status < 200 || status > 299) {
    if (typeof object?.detail === 'string' && object.detail) return { ok: false, message: object.detail };
    if (status === 422) return { ok: false, message: 'Basil did not accept that value. Check it and try again.' };
    return { ok: false, message: `The cloud transcription request failed (status ${status}).` };
  }
  if (!object) return { ok: false, message: 'Basil returned a response that could not be read.' };
  return { ok: true, object };
}

/** `TranscriptionApiModelsPayloadBuilder.catalog`. */
const TRANSCRIPTION_API_CATALOG: ReadonlyArray<{ id: string; displayName: string; description: string }> = [
  { id: 'openai-whisper-1', displayName: 'Whisper (OpenAI API)', description: "OpenAI's hosted Whisper model -- proven, reliable transcription" },
  { id: 'openai-gpt-4o-transcribe', displayName: 'GPT-4o Transcribe (OpenAI API)', description: 'GPT-4o-based transcription -- higher accuracy, higher cost' },
  { id: 'openai-gpt-4o-mini-transcribe', displayName: 'GPT-4o Mini Transcribe (OpenAI API)', description: 'Smaller GPT-4o transcription -- good balance of cost and quality' },
];

interface ReasoningModel {
  id: string;
  name: string;
  description: string;
  capabilities: string[];
  supportsExtendedThinking: boolean;
  isEnabled: boolean;
}

interface ReasoningProvider {
  id: string;
  name: string;
  isEnabled: boolean;
  usingOwnApiKey: boolean;
  localUsingOwnApiKey: boolean;
  hasKey: boolean;
  models: ReasoningModel[];
}

const CAPABILITIES = new Set(['reasoning', 'vision', 'transcription']);

function capitalized(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1).toLowerCase() : text;
}

/** `APIModelManager.loadApiModels`: the three providers in id order, models in `model_order`, keeping the local key-source toggle across refreshes. */
export function parseReasoningProviders(raw: unknown, existing: ReasoningProvider[]): { useApiModels: boolean; providers: ReasoningProvider[] } {
  const response = asRecord(raw);
  const apiModels = asRecord(response.api_models);
  const providers: ReasoningProvider[] = [];
  for (const providerId of ['anthropic', 'openai', 'gemini']) {
    if (!(providerId in apiModels)) continue;
    const data = asRecord(apiModels[providerId]);
    const models = asRecord(data.models);
    const order = asArray(data.model_order).filter((id): id is string => typeof id === 'string');
    const ids = order.length > 0 ? order : Object.keys(models);
    const modelInfos: ReasoningModel[] = [];
    for (const modelId of ids) {
      if (!(modelId in models)) continue;
      const details = asRecord(models[modelId]);
      modelInfos.push({
        id: modelId,
        name: str(details.display_name, str(details.name, modelId)),
        description: str(details.description),
        capabilities: asArray(details.capabilities).filter((c): c is string => typeof c === 'string').map((c) => c.toLowerCase()).filter((c) => CAPABILITIES.has(c)),
        supportsExtendedThinking: bool(details.supports_extended_thinking),
        isEnabled: bool(details.enabled),
      });
    }
    const usingOwnApiKey = bool(data.using_own_api_key);
    const prior = existing.find((provider) => provider.id === providerId);
    providers.push({
      id: providerId,
      name: capitalized(providerId),
      isEnabled: bool(data.enabled),
      usingOwnApiKey,
      localUsingOwnApiKey: existing.length === 0 ? usingOwnApiKey : (prior?.localUsingOwnApiKey ?? usingOwnApiKey),
      hasKey: bool(data.has_key),
      models: modelInfos,
    });
  }
  providers.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { useApiModels: bool(asRecord(response.settings).use_api_models), providers };
}

/** The Cloud Transcription, Transcription API Models, and Reasoning API Models sub-tabs. */
export class ApiModelSettingsPanels implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([CLOUD_BRIDGE, TRANSCRIPTION_API_BRIDGE, REASONING_API_BRIDGE]);
  private cloudTail: Promise<void> = Promise.resolve();
  private readonly transcription = { isLoading: false, useApi: false, openaiEnabled: false, openaiHasKey: false, enabledIds: new Set<string>(), error: null as string | null };
  private readonly reasoning = { isLoading: false, useApiModels: false, providers: [] as ReasoningProvider[], error: null as string | null };
  private loadGeneration: Record<string, number> = {};

  constructor(private readonly deps: SettingsPanelDeps) {}

  async handleReady(windowId: string, handlerName: string): Promise<void> {
    const generation = (this.loadGeneration[handlerName] = (this.loadGeneration[handlerName] ?? 0) + 1);
    if (handlerName === CLOUD_BRIDGE) {
      const outcome = await this.cloudRequest('GET', '');
      this.deps.emit(windowId, CLOUD_BRIDGE, outcome.ok ? { type: 'state', state: outcome.object } : { type: 'loadError', message: outcome.message });
      return;
    }
    if (handlerName === TRANSCRIPTION_API_BRIDGE) {
      await this.loadTranscriptionApiModels();
      if (generation !== this.loadGeneration[handlerName]) return;
      if (this.transcription.error) this.deps.emit(windowId, handlerName, { type: 'loadError', message: this.transcription.error });
      else this.deps.emit(windowId, handlerName, { ...this.transcriptionEvent('init'), protocolVersion: 1 });
      return;
    }
    await this.loadReasoningApiModels();
    if (generation !== this.loadGeneration[handlerName]) return;
    if (this.reasoning.error) this.deps.emit(windowId, handlerName, { type: 'loadError', message: this.reasoning.error });
    else this.deps.emit(windowId, handlerName, { ...this.reasoningEvent('init'), protocolVersion: 1 });
  }

  async handleIntent(windowId: string, handlerName: string, body: JsonRecord): Promise<void> {
    const requestId = requestIdOf(body);
    const type = str(body.type);
    if (!requestId) {
      logMalformed(handlerName, type);
      return;
    }
    if (handlerName === CLOUD_BRIDGE) return this.handleCloudIntent(windowId, requestId, type, body);
    if (handlerName === TRANSCRIPTION_API_BRIDGE) return this.handleTranscriptionApiIntent(windowId, requestId, type, body);
    return this.handleReasoningIntent(windowId, requestId, type, body);
  }

  // Cloud transcription

  private async cloudRequest(method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: JsonRecord) {
    try {
      const response = await this.deps.api.requestRaw(method, `/meetings/cloud-transcription${path}`, body, {}, 30_000);
      return cloudOutcome(response.status, response.data);
    } catch (error) {
      return { ok: false as const, message: `Could not reach Basil: ${errorMessage(error, 'the request failed')}` };
    }
  }

  /** Runs requests one at a time in the order the page sent them, so quick successive changes cannot reach the backend out of order. */
  private enqueueCloud(work: () => Promise<void>): Promise<void> {
    const run = this.cloudTail.then(work, work);
    this.cloudTail = run.catch(() => undefined);
    return run;
  }

  private handleCloudIntent(windowId: string, requestId: string, type: string, body: JsonRecord): Promise<void> {
    const runIntent = (method: 'PUT' | 'DELETE', path: string, payload?: JsonRecord) =>
      this.enqueueCloud(async () => {
        const outcome = await this.cloudRequest(method, path, payload);
        if (outcome.ok) {
          this.deps.emit(windowId, CLOUD_BRIDGE, { type: 'state', state: outcome.object });
          this.deps.emit(windowId, CLOUD_BRIDGE, intentResult(requestId, true));
        } else {
          this.deps.emit(windowId, CLOUD_BRIDGE, intentResult(requestId, false, outcome.message));
        }
      });
    const provider = cloudProvider(body.provider);
    switch (type) {
      case 'requestUpdateSettings': {
        const patch = cloudSettingsPatch(body.patch);
        return patch ? runIntent('PUT', '/settings', patch) : Promise.resolve(logMalformed('CLOUD_TRANSCRIPTION', type));
      }
      case 'requestSaveKey':
        return provider && typeof body.key === 'string' ? runIntent('PUT', `/keys/${provider}`, { api_key: body.key }) : Promise.resolve(logMalformed('CLOUD_TRANSCRIPTION', type));
      case 'requestRemoveKey':
        return provider ? runIntent('DELETE', `/keys/${provider}`) : Promise.resolve(logMalformed('CLOUD_TRANSCRIPTION', type));
      case 'requestCheck':
        if (!provider) return Promise.resolve(logMalformed('CLOUD_TRANSCRIPTION', type));
        // The connection check sends no meeting audio. Its `ok` and `message` fields become the request result.
        return this.enqueueCloud(async () => {
          const outcome = await this.cloudRequest('POST', '/check', { provider });
          if (outcome.ok) this.deps.emit(windowId, CLOUD_BRIDGE, { type: 'intentResult', requestId, status: outcome.object.ok === true ? 'success' : 'error', ...(typeof outcome.object.message === 'string' ? { message: outcome.object.message } : {}) });
          else this.deps.emit(windowId, CLOUD_BRIDGE, intentResult(requestId, false, outcome.message));
        });
      default:
        logMalformed('CLOUD_TRANSCRIPTION', type);
        return Promise.resolve();
    }
  }

  // Transcription API models

  private async loadTranscriptionApiModels(): Promise<void> {
    const t = this.transcription;
    t.isLoading = true;
    t.error = null;
    try {
      const response = asRecord(await this.deps.api.getJson<unknown>('/settings/api_models/transcription'));
      t.useApi = bool(response.api_transcription_models_enabled);
      t.enabledIds = new Set(asArray(response.models).map((model) => str(asRecord(model).id)).filter(Boolean));
      const openai = asRecord(asRecord(response.providers).openai);
      if ('enabled' in openai) t.openaiEnabled = bool(openai.enabled);
      if ('has_key' in openai) t.openaiHasKey = bool(openai.has_key);
      const settings = asRecord(asRecord(await this.deps.api.getJson<unknown>('/settings/models')).settings);
      if (typeof settings.use_api_transcription_models === 'boolean') t.useApi = settings.use_api_transcription_models;
      if (typeof settings.openai_transcription_enabled === 'boolean') t.openaiEnabled = settings.openai_transcription_enabled;
    } catch (error) {
      t.error = `Failed to load transcription API models: ${errorMessage(error, 'the request failed')}`;
    }
    t.isLoading = false;
  }

  private transcriptionEvent(type: 'init' | 'snapshot'): JsonRecord {
    const t = this.transcription;
    return {
      type,
      isLoading: t.isLoading,
      useApiTranscriptionModels: t.useApi,
      openaiEnabled: t.openaiEnabled,
      openaiHasKey: t.openaiHasKey,
      models: TRANSCRIPTION_API_CATALOG.map((entry) => ({ ...entry, enabled: t.enabledIds.has(entry.id) })),
    };
  }

  private async handleTranscriptionApiIntent(windowId: string, requestId: string, type: string, body: JsonRecord): Promise<void> {
    const t = this.transcription;
    const { api } = this.deps;
    const finish = (succeeded: boolean, message: string | null) => {
      this.deps.emit(windowId, TRANSCRIPTION_API_BRIDGE, this.transcriptionEvent('snapshot'));
      this.deps.emit(windowId, TRANSCRIPTION_API_BRIDGE, { type: 'intentResult', requestId, status: succeeded ? 'success' : 'error', ...(message ? { message } : {}) });
    };
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : null;
    switch (type) {
      case 'requestToggleMaster': {
        if (enabled === null) return logMalformed('TRANSCRIPTION_API_MODELS', type);
        try {
          const response = asRecord(await api.putJson<unknown>('/settings/api_models/transcription/toggle', { enabled }));
          t.useApi = bool(response.api_transcription_models_enabled);
          const providersEnabled = asRecord(response.providers_enabled);
          if (typeof providersEnabled.openai === 'boolean') t.openaiEnabled = providersEnabled.openai;
          if (enabled) await this.loadTranscriptionApiModels();
        } catch (error) {
          t.error = `Failed to toggle API transcription: ${errorMessage(error, 'the request failed')}`;
          t.useApi = !enabled;
        }
        return finish(t.useApi === enabled, t.useApi === enabled ? null : (t.error ?? 'Failed to update API transcription models.'));
      }
      case 'requestToggleProvider': {
        if (enabled === null) return logMalformed('TRANSCRIPTION_API_MODELS', type);
        t.openaiEnabled = enabled;
        try {
          await api.putJson('/settings/api_models/transcription/providers/openai', { enabled });
          if (enabled) await this.loadTranscriptionApiModels();
        } catch (error) {
          t.error = `Failed to update provider: ${errorMessage(error, 'the request failed')}`;
          t.openaiEnabled = !enabled;
        }
        return finish(t.openaiEnabled === enabled, t.openaiEnabled === enabled ? null : (t.error ?? 'Failed to update the OpenAI transcription provider.'));
      }
      case 'requestToggleModel': {
        if (enabled === null || typeof body.modelId !== 'string') return logMalformed('TRANSCRIPTION_API_MODELS', type);
        const modelId = body.modelId;
        try {
          await api.putJson(`/settings/api_models/transcription/openai/${encodeURIComponent(modelId)}`, { enabled, set_as_default: false });
          await this.loadTranscriptionApiModels();
        } catch (error) {
          t.error = `Failed to update model: ${errorMessage(error, 'the request failed')}`;
        }
        const ok = t.enabledIds.has(modelId) === enabled;
        return finish(ok, ok ? null : (t.error ?? 'Failed to update the model.'));
      }
      case 'requestSaveApiKey': {
        if (typeof body.key !== 'string') return logMalformed('TRANSCRIPTION_API_MODELS', type);
        if (!body.key) {
          this.deps.emit(windowId, TRANSCRIPTION_API_BRIDGE, intentResult(requestId, false, 'API key cannot be empty.'));
          return;
        }
        let result: { valid: boolean; message: string };
        try {
          const test = asRecord(await api.postJson<unknown>('/settings/api_models/api_keys/test', { provider: 'openai', key: body.key }));
          if (test.valid === true) {
            await api.postJson('/settings/api_models/api_keys', { provider: 'openai', key: body.key });
            result = { valid: true, message: 'API key is valid and saved' };
            t.openaiEnabled = true;
            try {
              await api.putJson('/settings/api_models/transcription/providers/openai', { enabled: true });
              await this.loadTranscriptionApiModels();
            } catch (error) {
              t.error = `Failed to update provider: ${errorMessage(error, 'the request failed')}`;
              t.openaiEnabled = false;
            }
          } else {
            result = { valid: false, message: str(test.error, 'Invalid API key') };
          }
        } catch (error) {
          result = { valid: false, message: `Validation failed: ${errorMessage(error, 'the request failed')}` };
        }
        this.deps.emit(windowId, TRANSCRIPTION_API_BRIDGE, this.transcriptionEvent('snapshot'));
        this.deps.emit(windowId, TRANSCRIPTION_API_BRIDGE, { type: 'intentResult', requestId, status: result.valid ? 'success' : 'error', message: result.message });
        return;
      }
      default:
        logMalformed('TRANSCRIPTION_API_MODELS', type);
    }
  }

  // Reasoning API models

  private async loadReasoningApiModels(): Promise<void> {
    const r = this.reasoning;
    r.isLoading = true;
    r.error = null;
    try {
      const parsed = parseReasoningProviders(await this.deps.api.getJson<unknown>('/settings/api_models'), r.providers);
      r.useApiModels = parsed.useApiModels;
      r.providers = parsed.providers;
    } catch (error) {
      r.useApiModels = false;
      r.providers = [];
      r.error = `Failed to load API models: ${errorMessage(error, 'the request failed')}`;
    }
    r.isLoading = false;
  }

  private reasoningEvent(type: 'init' | 'snapshot'): JsonRecord {
    return {
      type,
      isLoading: this.reasoning.isLoading,
      useApiModels: this.reasoning.useApiModels,
      providers: this.reasoning.providers.map((provider) => ({
        id: provider.id,
        name: provider.name,
        enabled: provider.isEnabled,
        usingOwnApiKey: provider.localUsingOwnApiKey,
        hasKey: provider.hasKey,
        models: provider.models.map((model) => ({
          id: model.id,
          name: model.name,
          description: model.description,
          capabilities: [...model.capabilities],
          supportsExtendedThinking: model.supportsExtendedThinking,
          enabled: model.isEnabled,
        })),
      })),
    };
  }

  /** Every reasoning intent judges success from its own action's error, captured before the refresh, so a failed refresh cannot turn a real success into an error. */
  private async handleReasoningIntent(windowId: string, requestId: string, type: string, body: JsonRecord): Promise<void> {
    const r = this.reasoning;
    const { api } = this.deps;
    const providerId = typeof body.providerId === 'string' ? body.providerId : null;
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : null;
    const provider = () => r.providers.find((candidate) => candidate.id === providerId);
    const complete = async (actionError: string | null, judge: () => boolean, fallback: string, successMessage: string | null = null) => {
      await this.loadReasoningApiModels();
      this.deps.emit(windowId, REASONING_API_BRIDGE, this.reasoningEvent('snapshot'));
      const ok = actionError === null && judge();
      this.deps.emit(windowId, REASONING_API_BRIDGE, { type: 'intentResult', requestId, status: ok ? 'success' : 'error', ...(ok ? (successMessage ? { message: successMessage } : {}) : { message: actionError ?? r.error ?? fallback }) });
    };
    r.error = null;
    switch (type) {
      case 'requestToggleMaster': {
        if (enabled === null) return logMalformed('REASONING_API_MODELS', type);
        r.useApiModels = enabled;
        let actionError: string | null = null;
        try {
          await api.putJson('/settings/api_models/toggle', { enabled });
        } catch (error) {
          actionError = `Failed to update API models setting: ${errorMessage(error, 'the request failed')}`;
          r.useApiModels = !enabled;
        }
        return complete(actionError, () => r.useApiModels === enabled, 'Failed to update API models.');
      }
      case 'requestToggleProvider': {
        if (enabled === null || !providerId) return logMalformed('REASONING_API_MODELS', type);
        const current = provider();
        if (current) current.isEnabled = enabled;
        let actionError: string | null = null;
        try {
          await api.putJson(`/settings/api_models/api_providers/${encodeURIComponent(providerId)}`, { enabled, use_own_api_key: current?.usingOwnApiKey ?? false });
        } catch (error) {
          actionError = `Note: ${errorMessage(error, 'the request failed')}`;
          if (current) current.isEnabled = !enabled;
        }
        return complete(actionError, () => provider()?.isEnabled === enabled, 'Failed to update the provider.');
      }
      case 'requestToggleProviderKeySource': {
        if (!providerId || typeof body.useOwnKey !== 'boolean') return logMalformed('REASONING_API_MODELS', type);
        if (body.useOwnKey) {
          this.deps.emit(windowId, REASONING_API_BRIDGE, intentResult(requestId, false, 'Key source can only be enabled by saving an API key.'));
          return;
        }
        const current = provider();
        if (current) current.localUsingOwnApiKey = false;
        let actionError: string | null = null;
        try {
          await api.putJson(`/settings/api_models/api_providers/${encodeURIComponent(providerId)}`, { enabled: current?.isEnabled ?? false, use_own_api_key: false });
        } catch (error) {
          actionError = `Note: ${errorMessage(error, 'the request failed')}`;
          if (current) current.localUsingOwnApiKey = true;
        }
        return complete(actionError, () => provider()?.localUsingOwnApiKey === false, 'Failed to update the API key source.');
      }
      case 'requestToggleModel': {
        if (enabled === null || !providerId || typeof body.modelId !== 'string') return logMalformed('REASONING_API_MODELS', type);
        const modelId = body.modelId;
        const current = provider();
        const model = current?.models.find((candidate) => candidate.id === modelId);
        if (model) model.isEnabled = enabled;
        let actionError: string | null = null;
        if (enabled && current && current.localUsingOwnApiKey && !current.hasKey) {
          actionError = `You need to set an API key for ${current.name} before enabling models`;
        } else {
          try {
            await api.putJson(`/settings/api_models/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`, { enabled, set_as_default_for: null });
          } catch (error) {
            actionError = `Failed to update model: ${errorMessage(error, 'the request failed')}`;
          }
        }
        if (actionError && model) model.isEnabled = !enabled;
        return complete(actionError, () => provider()?.models.find((candidate) => candidate.id === modelId)?.isEnabled === enabled, 'Failed to update the model.');
      }
      case 'requestSaveApiKey': {
        if (!providerId || typeof body.key !== 'string') return logMalformed('REASONING_API_MODELS', type);
        if (!body.key) {
          this.deps.emit(windowId, REASONING_API_BRIDGE, intentResult(requestId, false, 'API key cannot be empty.'));
          return;
        }
        const current = provider();
        if (!current) {
          this.deps.emit(windowId, REASONING_API_BRIDGE, intentResult(requestId, false, 'Unknown provider.'));
          return;
        }
        current.localUsingOwnApiKey = true;
        const result = await this.saveReasoningApiKey(providerId, body.key, current);
        await this.loadReasoningApiModels();
        this.deps.emit(windowId, REASONING_API_BRIDGE, this.reasoningEvent('snapshot'));
        const ok = result.isValid && result.error === null;
        this.deps.emit(windowId, REASONING_API_BRIDGE, { type: 'intentResult', requestId, status: ok ? 'success' : 'error', ...(ok ? (result.message ? { message: result.message } : {}) : { message: result.error ?? result.message ?? 'Failed to save API key.' }) });
        return;
      }
      case 'requestRemoveApiKey': {
        if (!providerId) return logMalformed('REASONING_API_MODELS', type);
        // The Gemini provider accepts a key saved under either credential name.
        const credentialNames = providerId === 'gemini' ? ['google', 'gemini'] : [providerId];
        let removeError: string | null = null;
        for (const name of credentialNames) {
          try {
            await api.deleteJson(`/settings/api_models/api_keys/${encodeURIComponent(name)}`);
          } catch (error) {
            removeError = errorMessage(error, 'The API key could not be removed.');
          }
        }
        if (removeError === null) {
          const current = provider();
          if (current) current.localUsingOwnApiKey = false;
        }
        await this.loadReasoningApiModels();
        this.deps.emit(windowId, REASONING_API_BRIDGE, this.reasoningEvent('snapshot'));
        const ok = removeError === null && provider()?.hasKey !== true;
        this.deps.emit(windowId, REASONING_API_BRIDGE, { type: 'intentResult', requestId, status: ok ? 'success' : 'error', ...(ok ? {} : { message: removeError ?? 'The API key could not be removed.' }) });
        return;
      }
      default:
        logMalformed('REASONING_API_MODELS', type);
    }
  }

  /** `APIModelManager.saveApiKey`: validate, save, then switch the provider to the person's own key. */
  private async saveReasoningApiKey(providerId: string, key: string, provider: ReasoningProvider): Promise<{ isValid: boolean; message: string | null; error: string | null }> {
    const { api } = this.deps;
    const name = capitalized(providerId);
    let test: JsonRecord;
    try {
      test = asRecord(await api.postJson<unknown>('/settings/api_models/api_keys/test', { provider: providerId, key }));
    } catch (error) {
      const message = errorMessage(error, 'the request failed');
      if (httpStatusOf(error) === 404) {
        try {
          await api.postJson('/settings/api_models/api_keys', { provider: providerId, key });
        } catch (saveError) {
          return { isValid: false, message: `Error saving API key: ${errorMessage(saveError, 'the request failed')}`, error: null };
        }
        const updateError = await this.useOwnKey(providerId, provider);
        return updateError ? { isValid: true, message: 'API key saved (validation unavailable), but failed to update provider settings', error: updateError } : { isValid: true, message: 'API key saved (validation service unavailable)', error: null };
      }
      return { isValid: false, message: `Error validating API key: ${message}`, error: null };
    }
    if (test.valid !== true) {
      let message = str(test.error, 'Invalid API key format');
      if (message.includes('API validation failed')) {
        if (message.includes('Invalid API key')) message = `The API key was rejected by ${name}. Please check that you've entered it correctly.`;
        else if (message.includes('Insufficient quota')) message = `Your ${name} account has insufficient quota or credits to use this API key.`;
      }
      return { isValid: false, message, error: null };
    }
    try {
      await api.postJson('/settings/api_models/api_keys', { provider: providerId, key });
    } catch (error) {
      return { isValid: false, message: `Error saving API key: ${errorMessage(error, 'the request failed')}`, error: null };
    }
    const updateError = await this.useOwnKey(providerId, provider);
    if (updateError) return { isValid: true, message: 'API key validated and saved successfully, but failed to update provider settings', error: updateError };
    const validationMethod = asRecord(test.details).api_validated === true ? 'API validation' : 'format validation';
    return { isValid: true, message: `API key validated (${validationMethod}) and saved successfully`, error: null };
  }

  private async useOwnKey(providerId: string, provider: ReasoningProvider): Promise<string | null> {
    if (!provider.localUsingOwnApiKey) return null;
    try {
      await this.deps.api.putJson(`/settings/api_models/api_providers/${encodeURIComponent(providerId)}`, { enabled: provider.isEnabled, use_own_api_key: true });
      return null;
    } catch (error) {
      return `Failed to update provider settings: ${errorMessage(error, 'the request failed')}`;
    }
  }
}