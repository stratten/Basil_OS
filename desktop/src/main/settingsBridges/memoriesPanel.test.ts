import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import { loadMemoriesModelOptions, MemoriesSettingsPanel, parseNarrativeProgress, parseZettelSettings, zettelSettingsBody } from './memoriesPanel';

const snake = {
  enabled_sources: ['meeting'],
  history_days: 30,
  carding_enabled: true,
  carding_interval_minutes: 15,
  limit_per_source_per_pass: 500,
  narrative_enabled: true,
  narrative_model: '',
  narrative_mode: 'scheduled',
  narrative_scheduled_time: '02:00',
  narrative_interval_minutes: 30,
  narrative_batch_size: 50,
  narrative_max_attempts: 3,
  narrative_max_records: 0,
};
const stats = { collected: 4, summarized: 2, awaiting_summary: 1, awaiting_retry: 0, failed: 1, awaiting_collection: 3, by_source: [{ kind: 'meeting', collected: 4, awaiting_collection: 3 }] };
const progress = { active: true, total: 10, processed: 4, finalized: 3, still_open: 1, failed: 0, remaining: 6, eta_seconds: 12.5 };
const installed = { Qwen: { variants: { a: { model_id: 'local:qwen', name: 'Qwen', capabilities: ['reasoning'], valid: true }, b: { model_id: 'local:asr', name: 'ASR', capabilities: ['transcription'], valid: true } } } };
const apiModels = { api_models_enabled: true, models: [{ id: 'api:a', name: 'a', display_name: 'Alpha', provider: 'openai', is_api_model: true }] };

type Route = (body?: unknown) => unknown;

function harness(overrides: Record<string, Route> = {}) {
  const calls: string[] = [];
  let current = { ...snake };
  const routes: Record<string, Route> = {
    'GET /settings/zettel': () => ({ settings: current }),
    'PUT /settings/zettel': (body) => {
      current = body as typeof snake;
      return { status: 'success', updated_settings: current };
    },
    'GET /settings/zettel/stats': () => stats,
    'GET /settings/zettel/narrative/progress': () => progress,
    'GET /models/installed': () => installed,
    'GET /settings/api_models/reasoning': () => apiModels,
    ...overrides,
  };
  const handle = async (method: string, routePath: string, body?: unknown) => {
    calls.push(`${method} ${routePath}`);
    const route = routes[`${method} ${routePath}`];
    if (!route) throw new BackendHttpError(404, method, routePath, '{"detail":"Not Found"}');
    return route(body);
  };
  const api = {
    getJson: (p: string) => handle('GET', p),
    postJson: (p: string, body?: unknown) => handle('POST', p, body),
    putJson: (p: string, body?: unknown) => handle('PUT', p, body),
  } as unknown as BackendApiClient;
  const events: Array<Record<string, unknown>> = [];
  const panel = new MemoriesSettingsPanel({ api, emit: (_w, _h, event) => void events.push(event) });
  return { panel, calls, events, current: () => current, api };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');

describe('memories parsing', () => {
  it('round-trips settings and rejects a mistyped field', () => {
    const settings = parseZettelSettings(snake, 'snake');
    expect(settings?.narrativeMaxRecords).toBe(0);
    expect(zettelSettingsBody(settings!)).toEqual(snake);
    expect(parseZettelSettings({ ...snake, history_days: 1.5 }, 'snake')).toBeNull();
    expect(parseZettelSettings(snake, 'camel')).toBeNull();
  });

  it('fills absent optional progress fields with null', () => {
    expect(parseNarrativeProgress(progress)).toMatchObject({ stillOpen: 1, etaSeconds: 12.5, lastError: null, canceling: null, processingStrategy: null });
    expect(() => parseNarrativeProgress({ ...progress, canceling: 'yes' })).toThrow();
  });

  it('lists local reasoning models before API models', async () => {
    const h = harness();
    expect(await loadMemoriesModelOptions(h.api)).toEqual([
      { id: 'local:qwen', displayName: 'Qwen', isLocal: true },
      { id: 'api:a', displayName: 'Alpha', isLocal: false },
    ]);
  });
});

describe('MemoriesSettingsPanel', () => {
  it('sends an init with settings, stats, progress and models', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    expect(h.events[0]).toMatchObject({ type: 'init', settings: { historyDays: 30 }, stats: { awaitingSummary: 1, bySource: [{ kind: 'meeting', awaitingCollection: 3 }] }, narrativeProgress: { remaining: 6 } });
    expect((h.events[0].availableModels as unknown[]).length).toBe(2);
  });

  it('keeps going without stats but fails without settings', async () => {
    const noStats = harness({ 'GET /settings/zettel/stats': () => ({}) });
    await noStats.panel.handleReady('w');
    expect(noStats.events[0]).toMatchObject({ type: 'init', stats: null });
    const broken = harness({ 'GET /settings/zettel': () => ({ settings: { history_days: 1 } }) });
    await broken.panel.handleReady('w');
    expect(broken.events).toEqual([{ type: 'loadError', message: 'Failed to load Memories settings.' }]);
  });

  it('saves settings, rejecting unknown models', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    const camel = { ...parseZettelSettings(snake, 'snake')!, historyDays: 60 };
    await h.panel.handleIntent('w', 'b', { type: 'requestUpdateSettings', requestId: 'r0', settings: { ...camel, narrativeModel: 'gone' } });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'The selected evaluator model is unavailable.' });
    await h.panel.handleIntent('w', 'b', { type: 'requestUpdateSettings', requestId: 'r1', settings: camel });
    expect(h.current().history_days).toBe(60);
    expect(results(h.events)[1]).toEqual({ type: 'intentResult', requestId: 'r1', status: 'success', message: null });
  });

  it('re-saves settings before summarizing and uses the default message', async () => {
    const h = harness({ 'POST /settings/zettel/narrative/run-now': () => ({ status: 'success' }) });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestSummarizeNow', requestId: 'r1' });
    const order = h.calls.filter((c) => c.startsWith('PUT') || c.startsWith('POST'));
    expect(order).toEqual(['PUT /settings/zettel', 'POST /settings/zettel/narrative/run-now']);
    expect(results(h.events)[0]).toMatchObject({ status: 'success', message: 'Summaries started.' });
  });

  it('reports failures and answers progress requests', async () => {
    const h = harness();
    await h.panel.handleIntent('w', 'b', { type: 'requestCollectNow', requestId: 'r0' });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Memories settings have not finished loading.' });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestCancelSummarize', requestId: 'r1' });
    expect(results(h.events)[1]).toMatchObject({ status: 'error', message: 'Error: failed to stop summaries' });
    await h.panel.handleIntent('w', 'b', { type: 'requestNarrativeProgress', requestId: 'r2' });
    expect(h.events.at(-1)).toMatchObject({ type: 'progress', requestId: 'r2', narrativeProgress: { processed: 4 } });
  });
});
