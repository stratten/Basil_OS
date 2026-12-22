import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import type { ProfileEditorRequest } from '../panels/profileEditorHost';
import { MemoryIntelligenceSettingsPanel, parseMemoryDocument, parseMemoryProposal, parseMemorySettingPatch } from './memoryIntelligencePanel';

const settings = {
  memory_after_task_enabled: true,
  memory_daily_enabled: false,
  memory_daily_time_local: '03:00',
  memory_processing_model: null,
  skill_after_task_enabled: true,
  skill_daily_enabled: true,
  skill_daily_time_local: '04:00',
  skill_processing_model: null,
  skill_reconciliation_min_instances: 3,
};
const doc = { file_name: 'profile.md', content: 'x', size_bytes: 10, cap_bytes: 4000, updated_at: '2026-12-01T00:00:00Z' };
const proposal = { id: 'p1', target_file_name: 'profile.md', entry: 'Likes tea', why: 'Said so', confidence: 'high', source: 'task', created_at: '2026-12-01T00:00:00Z', status: 'pending' };

type Route = (body?: unknown) => unknown;

function harness(overrides: Record<string, Route> = {}) {
  const calls: string[] = [];
  const routes: Record<string, Route> = {
    'GET /settings/memory-intelligence': () => ({ settings }),
    'GET /memory/': () => ({ documents: [doc] }),
    'GET /memory/promotions': () => ({ proposals: [proposal] }),
    'GET /models/installed': () => ({}),
    'GET /settings/api_models/reasoning': () => ({ api_models_enabled: true, models: [{ id: 'api:gpt', name: 'gpt', display_name: 'GPT', provider: 'openai', is_api_model: true }] }),
    ...overrides,
  };
  const handle = async (method: string, routePath: string, body?: unknown) => {
    calls.push(`${method} ${routePath}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`);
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
  const editors: Array<{ request: ProfileEditorRequest; onClose: (didChange: boolean) => void }> = [];
  const panel = new MemoryIntelligenceSettingsPanel({
    api,
    emit: (_w, _h, event) => void events.push(event),
    openProfileEditor: (request, onClose) => void editors.push({ request, onClose }),
  });
  return { panel, calls, events, editors, routes };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');

describe('memory intelligence parsing', () => {
  it('maps patches to one snake_case key with a value of the right type', () => {
    expect(parseMemorySettingPatch({ field: 'memoryDailyEnabled', value: true })).toEqual({ key: 'memory_daily_enabled', value: true });
    expect(parseMemorySettingPatch({ field: 'memoryDailyEnabled', value: 'yes' })).toBeNull();
    expect(parseMemorySettingPatch({ field: 'memoryProcessingModel', value: null })).toEqual({ key: 'memory_processing_model', value: null });
    expect(parseMemorySettingPatch({ field: 'memoryProcessingModel', value: '  ' })).toBeNull();
    expect(parseMemorySettingPatch({ field: 'skillDailyEnabled', value: true })).toBeNull();
  });

  it('decodes documents and proposals strictly', () => {
    expect(parseMemoryDocument(doc)).toEqual({ fileName: 'profile.md', sizeBytes: 10, capBytes: 4000, updatedAt: '2026-12-01T00:00:00Z' });
    expect(() => parseMemoryDocument({ ...doc, size_bytes: '10' })).toThrow();
    expect(parseMemoryProposal({ ...proposal, why: null }).why).toBeNull();
    expect(() => parseMemoryProposal({ ...proposal, status: undefined })).toThrow();
  });
});

describe('MemoryIntelligenceSettingsPanel', () => {
  it('sends an init with settings, lists and models', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    const init = h.events[0];
    expect(init.type).toBe('init');
    expect(init.settings).toEqual({ memoryAfterTaskEnabled: true, memoryDailyEnabled: false, memoryDailyTimeLocal: '03:00', memoryProcessingModel: null });
    expect((init.documents as unknown[]).length).toBe(1);
    expect((init.proposals as unknown[]).length).toBe(1);
    expect(init.availableModels).toEqual([{ id: 'api:gpt', displayName: 'GPT' }]);
  });

  it('reports a load error when a list cannot be read', async () => {
    const h = harness({ 'GET /memory/promotions': () => ({ proposals: 'nope' }) });
    await h.panel.handleReady('w');
    expect(h.events).toEqual([{ type: 'loadError', message: 'Failed to load Personal Context settings.' }]);
  });

  it('rejects settings changes before loading and unknown models', async () => {
    const h = harness({ 'PUT /settings/memory-intelligence': () => ({ status: 'success', updated_settings: { ...settings, memory_daily_enabled: true } }) });
    await h.panel.handleIntent('w', 'b', { type: 'updateSetting', requestId: 'r0', field: 'memoryDailyEnabled', value: true });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Memory settings have not finished loading.' });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'updateSetting', requestId: 'r1', field: 'memoryProcessingModel', value: 'missing' });
    expect(results(h.events)[1]).toMatchObject({ status: 'error', message: 'The selected evaluator model is unavailable.' });
    await h.panel.handleIntent('w', 'b', { type: 'updateSetting', requestId: 'r2', field: 'memoryDailyEnabled', value: true });
    expect(h.calls).toContain('PUT /settings/memory-intelligence {"memory_daily_enabled":true}');
    expect(results(h.events)[2]).toMatchObject({ requestId: 'r2', status: 'success' });
    expect((h.events.at(-1)?.settings as Record<string, unknown>).memoryDailyEnabled).toBe(true);
  });

  it('runs now, reports run errors, and declines proposals', async () => {
    const h = harness({
      'POST /memory/run-now': () => ({ memory_proposals_added: 1, skill_candidates_added: 0, errors: ['skills: offline'] }),
      'POST /memory/promotions/p1/decline': () => ({ status: 'success' }),
    });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'runIntelligenceNow', requestId: 'r1' });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Memory intelligence completed with errors: skills: offline' });
    await h.panel.handleIntent('w', 'b', { type: 'declineProposal', requestId: 'r2', id: 'gone' });
    expect(results(h.events)[1]).toMatchObject({ status: 'error', message: 'The selected memory proposal is unavailable.' });
    h.routes['GET /memory/promotions'] = () => ({ proposals: [] });
    await h.panel.handleIntent('w', 'b', { type: 'declineProposal', requestId: 'r3', id: 'p1' });
    expect(results(h.events)[2]).toMatchObject({ requestId: 'r3', status: 'success' });
    expect(h.events.at(-2)).toMatchObject({ type: 'snapshot', proposals: [] });
  });

  it('opens known files in the profile editor and reloads after a change', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'openMemoryFile', fileName: 'unknown.md' });
    expect(h.editors).toEqual([]);
    await h.panel.handleIntent('w', 'b', { type: 'openMemoryFile', fileName: 'profile.md' });
    expect(h.editors[0].request).toEqual({ kind: 'memoryFile', name: 'profile.md' });
    const before = h.events.length;
    h.editors[0].onClose(false);
    h.editors[0].onClose(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.events.slice(before).map((e) => e.type)).toEqual(['snapshot']);
  });
});
