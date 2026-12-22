import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import type { ReasoningDefaultsModel } from './reasoningDefaultsModel';
import { parseSavedSkill, parseSkillCandidate, SkillsSettingsPanel } from './skillsPanel';

const settings = {
  memory_after_task_enabled: true,
  memory_daily_enabled: false,
  memory_daily_time_local: '03:00',
  memory_processing_model: null,
  skill_after_task_enabled: false,
  skill_daily_enabled: true,
  skill_daily_time_local: '04:00',
  skill_processing_model: null,
  skill_reconciliation_min_instances: 3,
};
const candidate = { id: 'c1', title: 'Triage', when_to_use: 'Inbox', triggers: [], procedure_markdown: '1.', expected_result: 'done', source_task_ids: ['t'], source: 'task', created_at: '2026-12-01', status: 'pending', observation_count: 2 };
const skill = { slug: 'triage', title: 'Triage', when_to_use: 'Inbox', triggers: ['mail'], size_bytes: 20, cap_bytes: 4000, observation_count: 4, version: 2 };

type Route = (body?: unknown) => unknown;

function harness(overrides: Record<string, Route> = {}, confirm = true) {
  const calls: string[] = [];
  let current = { ...settings };
  const routes: Record<string, Route> = {
    'GET /settings/memory-intelligence': () => ({ settings: current }),
    'PUT /settings/memory-intelligence': (body) => {
      current = body as typeof settings;
      return { status: 'success', updated_settings: current };
    },
    'GET /memory/skill-candidates': () => ({ candidates: [candidate] }),
    'GET /memory/skills': () => ({ skills: [skill] }),
    'GET /memory/reconciliation/session/status': () => ({ active: false }),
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
    deleteJson: (p: string) => handle('DELETE', p),
  } as unknown as BackendApiClient;
  const reasoning = {
    state: { localModels: [{ id: 'local:qwen', name: 'qwen', displayName: 'Qwen', provider: 'local', isApiModel: false }], apiModels: [], customModels: [], useApiModels: false },
    loadReasoningModels: async () => {},
  } as unknown as ReasoningDefaultsModel;
  const events: Array<Record<string, unknown>> = [];
  const workspace = { opened: 0, focused: 0, onClose: null as null | (() => void) };
  const confirmations: string[] = [];
  const panel = new SkillsSettingsPanel({
    api,
    emit: (_w, _h, event) => void events.push(event),
    reasoning,
    confirmDestructive: async (title) => {
      confirmations.push(title);
      return confirm;
    },
    openProfileEditor: () => {},
    reconciliation: {
      open: (onClose) => {
        workspace.opened += 1;
        workspace.onClose = onClose;
      },
      focusOrReopen: () => void (workspace.focused += 1),
    },
  });
  return { panel, calls, events, routes, workspace, confirmations, current: () => current };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');

describe('skills parsing', () => {
  it('decodes candidates and saved skills strictly', () => {
    expect(parseSkillCandidate(candidate)).toEqual({ id: 'c1', title: 'Triage', whenToUse: 'Inbox', createdAt: '2026-12-01', observationCount: 2 });
    expect(() => parseSkillCandidate({ ...candidate, triggers: [1] })).toThrow();
    expect(parseSavedSkill(skill).lastUsed).toBeNull();
    expect(() => parseSavedSkill({ ...skill, version: 1.5 })).toThrow();
  });
});

describe('SkillsSettingsPanel', () => {
  it('sends an init with lists, settings and models', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    expect(h.events[0]).toMatchObject({
      type: 'init',
      skillDailyEnabled: true,
      skillReconciliationMinInstances: 3,
      availableSkillProcessingModels: [{ id: 'local:qwen', displayName: 'Qwen' }],
      reconciliationActive: false,
      statusMessage: null,
    });
    expect((h.events[0].savedSkills as unknown[]).length).toBe(1);
  });

  it('writes the whole settings object and validates the threshold and model', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestUpdateSkillDailyTimeLocal', requestId: 'r1', time: '05:30' });
    expect(h.current().skill_daily_time_local).toBe('05:30');
    expect(h.current().memory_after_task_enabled).toBe(true);
    expect(results(h.events)[0]).toMatchObject({ requestId: 'r1', status: 'success' });
    await h.panel.handleIntent('w', 'b', { type: 'requestUpdateSkillReconciliationMinInstances', requestId: 'r2', minInstances: 21 });
    expect(results(h.events)[1]).toMatchObject({ status: 'error', message: 'The reconciliation threshold must be between 1 and 20 observations.' });
    await h.panel.handleIntent('w', 'b', { type: 'requestUpdateSkillProcessingModel', requestId: 'r3', modelId: 'api:missing' });
    expect(results(h.events)[2]).toMatchObject({ status: 'error', message: 'The selected evaluator model is unavailable.' });
  });

  it('reports a failed settings write as an error result', async () => {
    const h = harness({ 'PUT /settings/memory-intelligence': () => { throw new BackendHttpError(500, 'PUT', '/settings/memory-intelligence', '{"detail":"disk full"}'); } });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestUpdateSkillDailyEnabled', requestId: 'r1', enabled: false });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Error updating skill settings: disk full' });
  });

  it('asks before deleting a skill and treats canceling as success', async () => {
    const canceled = harness({}, false);
    await canceled.panel.handleReady('w');
    await canceled.panel.handleIntent('w', 'b', { type: 'requestDeleteSkill', requestId: 'r1', slug: 'triage' });
    expect(canceled.confirmations).toEqual(['Delete "Triage"?']);
    expect(canceled.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
    expect(results(canceled.events)[0]).toMatchObject({ status: 'success' });

    const confirmed = harness({ 'DELETE /memory/skills/triage': () => ({ status: 'success' }) });
    await confirmed.panel.handleReady('w');
    confirmed.routes['GET /memory/skills'] = () => ({ skills: [] });
    await confirmed.panel.handleIntent('w', 'b', { type: 'requestDeleteSkill', requestId: 'r2', slug: 'triage' });
    expect(results(confirmed.events)[0]).toMatchObject({ requestId: 'r2', status: 'success' });
    expect(confirmed.events.at(-2)).toMatchObject({ type: 'snapshot', savedSkills: [], pendingSkillDeletionSlugs: [] });
  });

  it('starts a reconciliation session, locks candidates, and unlocks on close', async () => {
    const h = harness({ 'POST /memory/reconciliation/session': () => ({ status: 'success' }) });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'openReconciliationWorkspace' });
    expect(h.workspace.opened).toBe(1);
    expect(h.events.at(-1)).toMatchObject({ type: 'snapshot', reconciliationActive: true });
    await h.panel.handleIntent('w', 'b', { type: 'requestDeclineCandidate', requestId: 'r1', id: 'c1' });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Skill candidates are locked while the reconciliation workspace is open.' });
    h.workspace.onClose?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.events.at(-1)).toMatchObject({ type: 'snapshot', reconciliationActive: false });
  });

  it('focuses an existing session instead of starting another', async () => {
    const h = harness({ 'GET /memory/reconciliation/session/status': () => ({ active: true }) });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'openReconciliationWorkspace' });
    expect(h.workspace).toMatchObject({ opened: 0, focused: 1 });
    expect(h.calls).not.toContain('POST /memory/reconciliation/session');
  });

  it('runs skill intelligence and reports the summary', async () => {
    const h = harness({ 'POST /memory/run-now': () => ({ memory_proposals_added: 0, skill_candidates_added: 2, errors: [] }) });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestRunIntelligenceNow', requestId: 'r1' });
    expect(h.events.some((e) => e.type === 'snapshot' && e.isRunningSkillsIntelligence === true)).toBe(true);
    expect(results(h.events)[0]).toMatchObject({ status: 'success', message: 'Added 0 memory proposal(s) and 2 skill candidate(s).' });
  });
});
