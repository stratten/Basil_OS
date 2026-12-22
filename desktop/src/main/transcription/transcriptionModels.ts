export interface TranscriptionModelOption {
  id: string;
  displayName: string;
  isApiModel: boolean;
  provider: string | null;
}

export interface TranscriptionModelApi {
  getJson<T>(routePath: string, timeoutMs?: number): Promise<T>;
  postJson<T>(routePath: string, body?: unknown, timeoutMs?: number): Promise<T>;
}

export interface TranscriptionModelList {
  options: TranscriptionModelOption[];
  currentModelId: string;
}

export interface TranscriptionModelSwapResult {
  modelId: string;
  activationStatus: string | null;
}

const SWAP_TIMEOUT_MS = 180_000;

function compareNames(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** `TranscriptionModelOption.loadAll`: each of the three reads fails independently, leaving that part empty. */
export async function loadTranscriptionModels(api: TranscriptionModelApi): Promise<TranscriptionModelList> {
  const local: TranscriptionModelOption[] = [];
  try {
    const installed = await api.getJson<Record<string, { variants?: Record<string, { name?: unknown; capabilities?: unknown; valid?: unknown }> }>>('/models/installed');
    for (const modelType of Object.values(installed ?? {})) {
      for (const variant of Object.values(modelType?.variants ?? {})) {
        const capabilities = Array.isArray(variant.capabilities) ? variant.capabilities : [];
        if (variant.valid === true && typeof variant.name === 'string' && capabilities.includes('transcription')) {
          local.push({ id: variant.name, displayName: variant.name, isApiModel: false, provider: null });
        }
      }
    }
  } catch {
    // The picker is secondary; a failed read leaves this section empty.
  }

  const remote: TranscriptionModelOption[] = [];
  try {
    const response = await api.getJson<{ models?: Array<Record<string, unknown>>; api_transcription_models_enabled?: boolean }>('/settings/api_models/transcription');
    if (response.api_transcription_models_enabled === true) {
      for (const model of response.models ?? []) {
        if (typeof model.id !== 'string') continue;
        const displayName = typeof model.display_name === 'string' ? model.display_name : model.id;
        remote.push({ id: model.id, displayName, isApiModel: true, provider: typeof model.provider === 'string' ? model.provider : null });
      }
    }
  } catch {
    // Same as above.
  }

  let currentModelId = '';
  try {
    const response = await api.getJson<{ settings?: { transcription_model?: unknown } }>('/settings/models');
    if (typeof response.settings?.transcription_model === 'string') currentModelId = response.settings.transcription_model;
  } catch {
    // Same as above.
  }

  local.sort((left, right) => compareNames(left.displayName, right.displayName));
  return { options: [...local, ...remote], currentModelId };
}

export async function swapTranscriptionModel(api: TranscriptionModelApi, modelId: string): Promise<TranscriptionModelSwapResult> {
  const response = await api.postJson<{ model_id?: unknown; activation_status?: unknown }>('/settings/transcription/model/swap', { model_id: modelId }, SWAP_TIMEOUT_MS);
  return {
    modelId: typeof response.model_id === 'string' ? response.model_id : modelId,
    activationStatus: typeof response.activation_status === 'string' ? response.activation_status : null,
  };
}
