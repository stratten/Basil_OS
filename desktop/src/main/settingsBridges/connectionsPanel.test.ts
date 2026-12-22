import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import { connectionIconDataUrl, ICON_TOO_DETAILED_MESSAGE, ICON_UNREADABLE_MESSAGE } from './connections/connectionIconEncoder';
import { companionFailure, parseConnection, parseConnections } from './connections/connectionModels';
import { parseLocalServerIntent, registrationBody, validateLocalServerRegistration } from './connections/localServerIntents';
import { canonicalizeWorkspaceFolder, ConnectionsSettingsPanel, validateExternalUrl } from './connectionsPanel';

function wireConnection(overrides: Record<string, unknown> = {}) {
  return { id: 'c1', friendly_name: 'Linear', server_url: 'https://mcp.linear.app/mcp', enabled: true, registered_at: '2026-12-01T00:00:00Z', auth_kind: 'oauth', tools: [{ name: 'list', is_read_only_hint: true, policy: 'allow' }], ...overrides };
}

type Route = (body?: unknown) => unknown;

function harness(routes: Record<string, Route> = {}) {
  const calls: string[] = [];
  const all: Record<string, Route> = {
    'GET /settings/connections/starter_servers': () => ({ starter_servers: [{ id: 's', friendly_name: 'GitHub', server_url: 'https://api.githubcopilot.com/mcp/', description: 'Code' }] }),
    'GET /settings/connections': () => ({ connections: [wireConnection()] }),
    'GET /settings/connections/call_log?limit=50': () => ({ entries: [] }),
    'GET /settings/connections/gmail_transport': () => ({ saved: 'direct', effective: 'mcp', pinned_by_environment: false }),
    'GET /settings/provider-profiles': () => ({ profiles: [] }),
    ...routes,
  };
  const handle = async (method: string, routePath: string, body?: unknown) => {
    calls.push(`${method} ${routePath}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`);
    const route = all[`${method} ${routePath}`];
    if (!route) throw new BackendHttpError(404, method, routePath, '{"detail":"Not Found"}');
    return route(body);
  };
  const api = {
    getJson: (p: string) => handle('GET', p),
    postJson: (p: string, body?: unknown) => handle('POST', p, body),
    putJson: (p: string, body?: unknown) => handle('PUT', p, body),
    deleteJson: (p: string) => handle('DELETE', p),
  } as unknown as BackendApiClient;
  const secrets = new Map<string, string>();
  const events: Array<Record<string, unknown>> = [];
  const opened: string[] = [];
  const panel = new ConnectionsSettingsPanel({
    api,
    emit: (_w, _h, event) => void events.push(event),
    secrets: { store: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k), has: async (k) => secrets.has(k) },
    openExternal: async (url) => void opened.push(url),
    newId: () => 'new-id',
    pickWorkspaceFolder: async () => null,
    pickConnectionIcon: async () => null,
    sleep: () => Promise.resolve(),
  });
  return { panel, calls, events, secrets, opened, routes: all };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');

describe('connection models', () => {
  it('decodes all-or-nothing and defaults the auth kind in the payload', () => {
    expect(parseConnections({ connections: [wireConnection()] })[0]).toMatchObject({ friendlyName: 'Linear', tools: [{ name: 'list', description: null, isReadOnlyHint: true }] });
    expect(() => parseConnections({ connections: [wireConnection(), { id: 'broken' }] })).toThrow();
  });

  it('reports the background program failure in Swift words', () => {
    const local = (status: string, last_error: string | null) => parseConnection(wireConnection({ local_server: { command_summary: 'node x', secret_env: [], companion: { command_summary: 'c', start_with_basil: true, secret_env: [], status, log_tail: '', restart_count: 0, last_error } } }));
    expect(companionFailure(local('failed', '  '))).toBe('The background program for Linear stopped unexpectedly.');
    expect(companionFailure(local('failed', ' port in use '))).toBe('port in use');
    expect(companionFailure(local('needs_secrets', null))).toBe('The background program for Linear is missing a secret value.');
    expect(companionFailure(local('running', null))).toBeNull();
  });

  it('parses local server registrations and writes the snake-case body', () => {
    const intent = parseLocalServerIntent('requestRegisterLocalServer', { requestId: 'r', registration: { friendlyName: 'Notes', command: '/usr/bin/node', args: ['x.js'], env: {}, secretEnv: ['TOKEN'], cwd: '  ', companion: { command: 'helper', args: [], env: {}, secretEnv: ['KEY'], startWithBasil: false } }, secretValues: { TOKEN: 't' } });
    if (intent?.kind !== 'register') throw new Error('expected a registration');
    expect(intent.registration.cwd).toBeNull();
    expect(validateLocalServerRegistration(intent.registration, intent.secretValues)).toBe('A value for KEY is required.');
    expect(registrationBody(intent.registration, 'id1')).toEqual({ friendly_name: 'Notes', command: '/usr/bin/node', args: ['x.js'], env: {}, secret_env: ['TOKEN'], connection_id: 'id1', companion: { command: 'helper', args: [], env: {}, secret_env: ['KEY'], start_with_basil: false } });
    expect(parseLocalServerIntent('requestSetCompanionStartWithBasil', { requestId: 'r', connectionId: 'c' })).toBeNull();
  });

  it('accepts only https links and canonical folders', () => {
    expect(validateExternalUrl('http://example.com')).toBe('Only https:// URLs can be opened.');
    expect(validateExternalUrl('https://example.com')).toBeNull();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-ws-'));
    const file = path.join(dir, 'f');
    fs.writeFileSync(file, 'x');
    expect(canonicalizeWorkspaceFolder(dir)).toEqual({ root: fs.realpathSync(dir) });
    expect(canonicalizeWorkspaceFolder(file)).toEqual({ error: 'The selected location is not a folder.' });
    expect(canonicalizeWorkspaceFolder(path.join(dir, 'gone'))).toEqual({ error: 'The selected folder no longer exists.' });
    expect(canonicalizeWorkspaceFolder('relative')).toEqual({ error: 'The selected location is not a valid absolute path.' });
  });

  it('shrinks icons step by step and refuses what will not fit', async () => {
    const sizes: number[] = [];
    const image = { width: 400, height: 200, pngAtLongestSide: (side: number) => (sizes.push(side), Buffer.alloc(side >= 64 ? 40_000 : 100)) };
    expect(await connectionIconDataUrl(10, async () => image)).toMatch(/^data:image\/png;base64,/);
    expect(sizes).toEqual([128, 96, 64, 48]);
    await expect(connectionIconDataUrl(10, async () => ({ ...image, pngAtLongestSide: () => Buffer.alloc(40_000) }))).rejects.toThrow(ICON_TOO_DETAILED_MESSAGE);
    await expect(connectionIconDataUrl(10, async () => null)).rejects.toThrow(ICON_UNREADABLE_MESSAGE);
  });
});

describe('ConnectionsSettingsPanel', () => {
  it('sends a combined init and opens OAuth sign-in in the browser', async () => {
    const h = harness({ 'POST /settings/connections/start_oauth': () => ({ state: 's', authorization_url: 'https://auth.example/start' }) });
    await h.panel.handleReady('settings');
    expect(h.events[0]).toMatchObject({ type: 'init', protocolVersion: 1, gmailTransport: 'mcp', connections: [{ id: 'c1', authKind: 'oauth' }], starterServers: [{ friendlyName: 'GitHub' }], providerProfiles: [] });
    await h.panel.handleIntent('settings', 'b', { type: 'requestStartOAuth', requestId: 'r0', serverUrl: ' ', friendlyName: 'X' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestStartOAuth', requestId: 'r1', serverUrl: 'https://x', friendlyName: 'X', description: 'd' });
    expect(h.calls).toContain('POST /settings/connections/start_oauth {"server_url":"https://x","friendly_name":"X","description":"d"}');
    expect(h.opened).toEqual(['https://auth.example/start']);
    expect(results(h.events).map((e) => e.message)).toEqual(['A server URL is required.', 'Complete sign-in in your browser to finish adding X.']);
  });

  it('finishes a browser sign-in from the basil:// callback', async () => {
    const h = harness({ 'GET /settings/connections/c1/tools': () => wireConnection({ tools: [] }) });
    await h.panel.handleReady('settings');
    await h.panel.connections.connectionCompleted({ status: 'ok', connection_id: 'c1' });
    expect(h.panel.connections.statusMessage).toBe('Refreshed tool catalog: 0 tools for Linear.');
    await h.panel.connections.connectionCompleted({ status: 'error', message: 'denied' });
    expect(h.panel.connections.errorMessage).toBe('Connection failed: denied');
  });

  it('polls the GitHub device flow until it connects', async () => {
    let polls = 0;
    const h = harness({
      'POST /settings/connections/github/start_device_flow': () => ({ device_code: 'd', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5, requested_scopes: [] }),
      'POST /settings/connections/github/poll_device_flow': () => (++polls < 2 ? { status: 'pending', interval: 7 } : { status: 'ok', connection: wireConnection({ id: 'gh', friendly_name: 'GitHub', auth_kind: 'github_device' }) }),
      'GET /settings/connections/gh/tools': () => wireConnection({ id: 'gh', friendly_name: 'GitHub', auth_kind: 'github_device' }),
    });
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'b', { type: 'requestStartGitHubDeviceFlow', requestId: 'g', serverUrl: 'https://api.githubcopilot.com/mcp/', friendlyName: 'GitHub' });
    expect(h.opened).toEqual(['https://github.com/login/device']);
    expect(results(h.events).at(-1)).toMatchObject({ status: 'success', message: 'Refreshed tool catalog: 1 tools for GitHub.' });
    expect(h.panel.connections.githubDeviceFlow).toBeNull();
    expect(h.panel.connections.isAddingConnection).toBe(false);
  });

  it('keeps pasted tokens in the vault and refuses replacing an OAuth token', async () => {
    const h = harness({ 'POST /settings/connections/manual_token': () => wireConnection({ id: 'm1', friendly_name: 'Custom', auth_kind: 'manual_token' }), 'GET /settings/connections/m1/tools': () => wireConnection({ id: 'm1', friendly_name: 'Custom', auth_kind: 'manual_token' }) });
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'b', { type: 'requestRegisterManualToken', requestId: 'm', serverUrl: 'https://x', friendlyName: 'Custom', bearerToken: 'secret-token' });
    expect(h.secrets.get('m1')).toBe('secret-token');
    expect(h.calls.join('\n')).not.toContain('secret-token');
    await h.panel.handleIntent('settings', 'b', { type: 'requestReplaceConnectionToken', requestId: 'x', connectionId: 'c1', bearerToken: 't' });
    expect(results(h.events).at(-1)).toMatchObject({ status: 'error', message: 'Linear signs in through its provider. Use Reconnect instead.' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestRefreshTools', requestId: 'y', connectionId: 'missing' });
    expect(results(h.events).at(-1)).toMatchObject({ message: 'That connection no longer exists.' });
  });

  it('rolls back stored secrets when a local server cannot be added, and flags saved secrets', async () => {
    const h = harness({ 'POST /settings/connections/local_server': () => { throw new BackendHttpError(400, 'POST', '/settings/connections/local_server', '{"detail":"Command not found"}'); } });
    await h.panel.handleReady('settings');
    const registration = { friendlyName: 'Notes', command: 'node', args: [], env: {}, secretEnv: ['TOKEN'] };
    await h.panel.handleIntent('settings', 'b', { type: 'requestRegisterLocalServer', requestId: 'l', registration, secretValues: { TOKEN: 'v' } });
    expect(results(h.events).at(-1)).toMatchObject({ status: 'error', message: 'Could not add Notes: Command not found' });
    expect(h.secrets.size).toBe(0);

    h.routes['POST /settings/connections/local_server'] = () => wireConnection({ id: 'new-id', friendly_name: 'Notes', local_server: { command_summary: 'node', secret_env: ['TOKEN'] } });
    await h.panel.handleIntent('settings', 'b', { type: 'requestRegisterLocalServer', requestId: 'l2', registration, secretValues: { TOKEN: 'v' } });
    expect(h.secrets.get('new-id.env.TOKEN')).toBe('v');
    const snapshot = h.events.filter((e) => e.type === 'snapshot').at(-1) as { connections: Array<{ id: string; localServer: { secretEnv: unknown } | null }> };
    expect(snapshot.connections.find((c) => c.id === 'new-id')?.localServer?.secretEnv).toEqual([{ name: 'TOKEN', saved: true }]);
  });

  it('rejects stale provider profile revisions before calling the backend', async () => {
    const profile = { id: 'p', display_name: 'Codex', status: 'disabled', capability_state: 'unknown', routing_hints: [], revision: 3, has_observed_capabilities: false, active_workspace_grants: [], is_structurally_valid: true, created_at: 'a', updated_at: 'b' };
    const h = harness({ 'GET /settings/provider-profiles': () => ({ profiles: [profile] }), 'POST /settings/provider-profiles/p/enable': () => ({ ...profile, status: 'enabled', revision: 4, launch_argv: ['/bin/codex'], environment_allowlist: [] }) });
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'b', { type: 'requestSetProviderProfileEnabled', requestId: 's', profileId: 'p', expectedRevision: 2, enabled: true });
    expect(results(h.events).at(-1)).toMatchObject({ message: 'This provider profile was changed elsewhere. Reload and try again.' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestSetProviderProfileEnabled', requestId: 't', profileId: 'p', expectedRevision: 3, enabled: true });
    expect(results(h.events).at(-1)).toMatchObject({ status: 'success', message: 'Codex is enabled.' });
    expect(h.panel.profiles.profiles[0]).toMatchObject({ status: 'enabled', revision: 4 });
    expect(h.panel.profiles.profiles[0]).not.toHaveProperty('launchArgv');
  });
});
