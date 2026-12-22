import { describe, expect, it } from 'vitest';
import {
  loadReasoningModelCatalog,
  parseApiReasoningModels,
  parseInstalledReasoningModels,
  parseModelSettings,
  recommendedModelId,
} from './reasoningModels';
import type { BackendApiClient } from '../backend/backendApiClient';

const installed = {
  qwen: {
    variants: {
      '7b': { model_id: 'qwen-7b', name: 'Qwen 7B', capabilities: ['reasoning'], valid: true },
      broken: { model_id: 'qwen-broken', name: 'Qwen Broken', capabilities: ['reasoning'], valid: false },
      vision: { model_id: 'qwen-vl', name: 'Qwen VL', capabilities: ['vision'], valid: true },
    },
  },
};

const apiModels = {
  status: 'success',
  models: [
    { id: 'gpt-5', name: 'gpt-5', display_name: 'GPT-5', provider: 'openai', is_api_model: true },
    { id: 'missing-fields' },
  ],
};

describe('reasoningModels (port of ReasoningModels.swift)', () => {
  it('keeps only valid local variants with the reasoning capability', () => {
    expect(parseInstalledReasoningModels(installed)).toEqual([
      { id: 'qwen-7b', name: 'Qwen 7B', displayName: 'Qwen 7B', provider: 'qwen', isApiModel: false },
    ]);
    expect(parseInstalledReasoningModels(null)).toEqual([]);
  });

  it('reads API models in snake case and drops malformed entries', () => {
    expect(parseApiReasoningModels(apiModels)).toEqual([
      { id: 'gpt-5', name: 'gpt-5', displayName: 'GPT-5', provider: 'openai', isApiModel: true },
    ]);
  });

  it('recommends by id, then display name, then API/local preference, then the first model', () => {
    const models = [...parseInstalledReasoningModels(installed), ...parseApiReasoningModels(apiModels)];
    expect(recommendedModelId({ reasoningModel: 'gpt-5', useApiModels: false }, models)).toBe('gpt-5');
    expect(recommendedModelId({ reasoningModel: 'Qwen 7B', useApiModels: true }, models)).toBe('qwen-7b');
    expect(recommendedModelId({ reasoningModel: 'unknown', useApiModels: true }, models)).toBe('gpt-5');
    expect(recommendedModelId({ reasoningModel: 'unknown', useApiModels: true }, [])).toBeNull();
  });

  it('skips API models when they are turned off and returns nothing when settings fail', async () => {
    const responses: Record<string, unknown> = {
      '/settings/models': { status: 'success', settings: { reasoning_model: 'qwen-7b', use_api_models: false } },
      '/models/installed': installed,
    };
    const api = { getJson: async (route: string) => responses[route] } as unknown as BackendApiClient;
    const catalog = await loadReasoningModelCatalog(api);
    expect(catalog.models.map((m) => m.id)).toEqual(['qwen-7b']);
    expect(catalog.recommendedModelId).toBe('qwen-7b');

    const failing = { getJson: async () => { throw new Error('HTTP 500'); } } as unknown as BackendApiClient;
    expect(await loadReasoningModelCatalog(failing)).toEqual({ models: [], settings: null, recommendedModelId: null });
    expect(parseModelSettings({ settings: {} })).toBeNull();
  });
});
