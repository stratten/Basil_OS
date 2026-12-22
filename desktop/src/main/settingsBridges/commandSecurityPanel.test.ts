import { describe, expect, it } from 'vitest';
import type { BackendApiClient } from '../backend/backendApiClient';
import { approvalPatchBody, approvalPatchValidationError, CommandSecuritySettingsPanel, parseApprovalPatch, parseApprovalSettings, parseWhitelistPattern, whitelistValidationError } from './commandSecurityPanel';

const settings = {
  approval_mode: 'whitelist_only',
  show_full_command_in_prompt: true,
  remember_choice_option: true,
  auto_approve_read_only: true,
  block_dangerous_patterns: true,
  whitelisted_count: 9,
};
const pattern = { id: 'w1', pattern: 'ls', pattern_type: 'exact', description: 'list', added_date: '2026-12-01T10:00:00.123Z', last_used: null, use_count: 3, risk_level: 'low' };
const riskBody = { detail: { code: 'risk_confirmation_required', title: 'Allow risky mode?', message: 'Commands run without asking.' } };

type Raw = { status: number; data: unknown };

function harness(raw: (method: string, path: string, body: unknown, headers: Record<string, string>) => Raw, confirmAnswers: boolean[] = []) {
  const calls: string[] = [];
  let current: Record<string, unknown> = { ...settings };
  let patterns = [pattern];
  const api = {
    getJson: async (p: string) => {
      calls.push(`GET ${p}`);
      if (p === '/api/v1/agent-tasks/approval/settings') return current;
      return { patterns, total_count: patterns.length };
    },
    deleteJson: async (p: string) => {
      calls.push(`DELETE ${p}`);
      patterns = patterns.filter((row) => !p.endsWith(row.id));
      return {};
    },
    requestRaw: async (method: string, p: string, body: unknown, headers: Record<string, string>) => {
      calls.push(`${method} ${p} ${JSON.stringify(body)}${headers['X-Basil-Risk-Confirmed'] ? ' confirmed' : ''}`);
      const response = raw(method, p, body, headers);
      if (response.status === 200 && p.endsWith('/settings')) current = response.data as Record<string, unknown>;
      if (response.status === 200 && method === 'POST' && p.endsWith('/whitelist')) patterns = [...patterns, response.data as typeof pattern];
      return response;
    },
  } as unknown as BackendApiClient;
  const events: Array<Record<string, unknown>> = [];
  const prompts: string[] = [];
  const panel = new CommandSecuritySettingsPanel({
    api,
    emit: (_w, _h, event) => void events.push(event),
    confirmDestructive: async (title) => {
      prompts.push(title);
      return confirmAnswers.shift() ?? false;
    },
  });
  return { panel, calls, events, prompts };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');

describe('command security parsing', () => {
  it('fills Swift defaults and rejects unknown modes', () => {
    expect(parseApprovalSettings(settings)).toMatchObject({ approvalTimeoutSeconds: 120, timeoutBehavior: 'wait_forever', approvalPresentation: 'popup', safeExecutionMode: false });
    expect(() => parseApprovalSettings({ ...settings, approval_mode: 'yolo' })).toThrow();
    expect(parseWhitelistPattern(pattern).addedDate).toBe('2026-12-01T10:00:00Z');
    expect(() => parseWhitelistPattern({ ...pattern, added_date: 'soon' })).toThrow();
  });

  it('validates patches and patterns like Swift', () => {
    expect(parseApprovalPatch({ approvalTimeoutSeconds: 30.5 })).toBeNull();
    expect(approvalPatchValidationError({})).toBe('Choose a command approval setting to update.');
    expect(approvalPatchValidationError({ approvalTimeoutSeconds: 45 })).toBe('Approval timeout must be between 30 and 600 seconds in 30-second increments.');
    expect(approvalPatchValidationError({ approvalPresentation: 'inline', approvalTimeoutSeconds: 600 })).toBeNull();
    expect(approvalPatchBody({ safeExecutionMode: true, approvalMode: 'always_prompt' })).toEqual({ approval_mode: 'always_prompt', safe_execution_mode: true });
    expect(whitelistValidationError('  ', 'exact')).toBe('Pattern cannot be empty.');
    expect(whitelistValidationError('ls', 'glob')).toBe('Unrecognized pattern type.');
    expect(whitelistValidationError('(', 'regex')).toMatch(/^Invalid regular expression: /);
  });
});

describe('CommandSecuritySettingsPanel', () => {
  it('sends an init whose count matches the loaded list', async () => {
    const h = harness(() => ({ status: 500, data: null }));
    await h.panel.handleReady('w');
    expect(h.events[0]).toMatchObject({ type: 'init', isLoading: false, error: null, approvalSettings: { whitelistedCount: 1 } });
    expect((h.events[0].whitelistPatterns as unknown[]).length).toBe(1);
  });

  it('asks before a risky change and resends only after Allow', async () => {
    const allowed = harness((_m, _p, body, headers) => (headers['X-Basil-Risk-Confirmed'] ? { status: 200, data: { ...settings, ...(body as object) } } : { status: 428, data: riskBody }), [true]);
    await allowed.panel.handleReady('w');
    await allowed.panel.handleIntent('w', 'b', { type: 'requestUpdateApprovalSetting', requestId: 'r1', patch: { approvalMode: 'always_approve' } });
    expect(allowed.prompts).toEqual(['Allow risky mode?']);
    expect(allowed.calls.filter((c) => c.startsWith('POST'))).toEqual([
      'POST /api/v1/agent-tasks/approval/settings {"approval_mode":"always_approve"}',
      'POST /api/v1/agent-tasks/approval/settings {"approval_mode":"always_approve"} confirmed',
    ]);
    expect(results(allowed.events)[0]).toMatchObject({ requestId: 'r1', status: 'success' });

    const declined = harness(() => ({ status: 428, data: riskBody }), [false]);
    await declined.panel.handleReady('w');
    await declined.panel.handleIntent('w', 'b', { type: 'requestUpdateApprovalSetting', requestId: 'r2', patch: { approvalMode: 'always_approve' } });
    expect(declined.calls.filter((c) => c.endsWith('confirmed'))).toEqual([]);
    expect(results(declined.events)[0]).toMatchObject({ status: 'error', message: 'Failed to update command approval settings: The change was not confirmed.' });
  });

  it('adds patterns, rejecting invalid ones without a request', async () => {
    const added = { ...pattern, id: 'w2', pattern: '^git status$', pattern_type: 'regex', description: '' };
    const h = harness(() => ({ status: 200, data: added }));
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestAddWhitelistPattern', requestId: 'r0', pattern: '[', patternType: 'regex' });
    expect(results(h.events)[0].status).toBe('error');
    expect(h.calls.some((c) => c.startsWith('POST'))).toBe(false);
    await h.panel.handleIntent('w', 'b', { type: 'requestAddWhitelistPattern', requestId: 'r1', pattern: '^git status$', patternType: 'regex' });
    expect(h.calls).toContain('POST /api/v1/agent-tasks/whitelist {"pattern":"^git status$","pattern_type":"regex","description":"","risk_level":"low"}');
    expect(results(h.events)[1]).toMatchObject({ requestId: 'r1', status: 'success' });
    expect((h.events.at(-2)?.whitelistPatterns as unknown[]).length).toBe(2);
  });

  it('confirms removal and reports canceling', async () => {
    const h = harness(() => ({ status: 500, data: null }), [false, true]);
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestDeleteWhitelistPattern', requestId: 'r1', id: 'w1' });
    expect(results(h.events)[0]).toEqual({ type: 'intentResult', requestId: 'r1', status: 'canceled' });
    await h.panel.handleIntent('w', 'b', { type: 'requestDeleteWhitelistPattern', requestId: 'r2', id: 'w1' });
    expect(h.calls).toContain('DELETE /api/v1/agent-tasks/whitelist/w1');
    expect(results(h.events)[1]).toMatchObject({ requestId: 'r2', status: 'success' });
    expect(h.prompts).toEqual(['Remove Whitelisted Command?', 'Remove Whitelisted Command?']);
  });
});
