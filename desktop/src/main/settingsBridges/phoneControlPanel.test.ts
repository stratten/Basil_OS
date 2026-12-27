import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import { PhoneControlSettingsPanel, phoneControlPayload, settingsPatchBody } from './phoneControlPanel';

const rawStatus = {
  state: 'running',
  detail: '',
  settings: { enabled: true, transport: 'local_folder', local_folder_path: '/Users/me/Sync', default_approval_policy: 'all', trust_folder_access: false, encrypt_documents: true, dropbox_app_key: '', google_client_id: 'gid' },
  dropbox: { signed_in: false, built_in: true, using_own_app: false, state: 'idle', detail: '' },
  google_drive: { signed_in: true, has_secret: true, built_in: true, using_own_app: false, state: 'connected', detail: '' },
  service: {
    last_error: '',
    last_pass_at: '2026-12-26T10:00:00.000Z',
    diagnostics: ['one', 7],
    encrypted: true,
    pairing: { trust_level: 'confirm', code: '123456', expires_at: '2026-12-26T10:10:00.000Z' },
    pending_confirmations: [{ request_id: 'r1', peer_id: 'p1', display_name: 'Pat iPhone', platform: 'ios', expires_at: '2026-12-26T10:05:00.000Z' }],
  },
  peers: [{ peer_id: 'p0', display_name: 'Old phone', platform: 'ios', paired_at: '2026-12-01T00:00:00.000Z', revoked_at: null, last_seen_at: null, approval_policy: 'all' }],
  audit: [{ at: '2026-12-26T09:00:00.000Z', event: 'peer_revoked', peer_id: 'p9', detail: null }],
};

function harness(options: { confirm?: boolean; folder?: string | null; failWith?: BackendHttpError } = {}) {
  const calls: string[] = [];
  const opened: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  let status: Record<string, unknown> = JSON.parse(JSON.stringify(rawStatus));
  const record = async (method: string, path: string, body?: unknown) => {
    calls.push(`${method} ${path} ${body === undefined ? '' : JSON.stringify(body)}`.trim());
    if (options.failWith && method !== 'GET') throw options.failWith;
    if (path.endsWith('/dropbox/connect')) return { authorize_url: 'https://www.dropbox.com/oauth2/authorize?x=1' };
    if (path.endsWith('/google-drive/connect')) return { authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' };
    return method === 'GET' ? status : {};
  };
  const api = {
    getJson: (path: string) => record('GET', path),
    putJson: (path: string, body: unknown) => record('PUT', path, body),
    postJson: (path: string, body: unknown) => record('POST', path, body),
  } as unknown as BackendApiClient;
  const panel = new PhoneControlSettingsPanel({
    api,
    emit: (_w, _h, event) => void events.push(event),
    confirmDestructive: async () => options.confirm ?? true,
    pickFolder: async () => (options.folder === undefined ? '/Users/me/Dropbox/Basil' : options.folder),
    openExternal: async (url) => void opened.push(url),
  });
  return { panel, calls, events, opened, setStatus: (next: Record<string, unknown>) => (status = next) };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((event) => event.type === 'intentResult');

afterEach(() => vi.useRealTimers());

describe('phone control payload', () => {
  it('maps the backend status to the page shape and drops malformed rows', () => {
    const payload = phoneControlPayload(rawStatus) as Record<string, any>;
    expect(payload.settings).toMatchObject({ enabled: true, transport: 'local_folder', localFolderPath: '/Users/me/Sync', encryptDocuments: true });
    expect(payload.service.diagnostics).toEqual(['one']);
    expect(payload.service.pairing).toEqual({ trustLevel: 'confirm', code: '123456', expiresAt: '2026-12-26T10:10:00.000Z' });
    expect(payload.service.pendingConfirmations[0]).toMatchObject({ requestId: 'r1', displayName: 'Pat iPhone' });
    expect(payload.peers[0]).toMatchObject({ peerId: 'p0', revokedAt: null });
    expect(payload.audit[0]).toMatchObject({ event: 'peer_revoked', detail: null });
  });

  it('reports an idle service as null and survives garbage', () => {
    expect((phoneControlPayload({ state: 'off', settings: {}, service: null }) as any).service).toBeNull();
    expect(() => phoneControlPayload(42)).not.toThrow();
  });
});

describe('settings patch validation', () => {
  it('maps known keys and rejects unknown keys, bad types, and empty patches', () => {
    expect(settingsPatchBody({ enabled: true, defaultApprovalPolicy: 'low_medium_only', dropboxAppKey: 'abc' })).toEqual({ enabled: true, default_approval_policy: 'low_medium_only', dropbox_app_key: 'abc' });
    expect(settingsPatchBody({})).toBeNull();
    expect(settingsPatchBody(null)).toBeNull();
    expect(settingsPatchBody({ enabled: 'yes' })).toBeNull();
    expect(settingsPatchBody({ transport: 'onedrive' })).toBeNull();
    expect(settingsPatchBody({ defaultApprovalPolicy: 'sometimes' })).toBeNull();
    expect(settingsPatchBody({ enabled: true, surprise: 1 })).toBeNull();
  });
});

describe('PhoneControlSettingsPanel', () => {
  it('loads on ready and starts quiet polling that only emits on change, until the window closes', async () => {
    vi.useFakeTimers();
    const { panel, events, setStatus } = harness();
    await panel.handleReady('w');
    expect(events.map((event) => event.type)).toEqual(['init']);
    await vi.advanceTimersByTimeAsync(3100);
    expect(events).toHaveLength(1);
    setStatus({ ...JSON.parse(JSON.stringify(rawStatus)), state: 'error', detail: 'down' });
    await vi.advanceTimersByTimeAsync(3100);
    expect(events.at(-1)).toMatchObject({ type: 'snapshot', status: { state: 'error', detail: 'down' } });
    panel.handleSettingsClosed();
    const count = events.length;
    setStatus({ ...JSON.parse(JSON.stringify(rawStatus)), state: 'off' });
    await vi.advanceTimersByTimeAsync(10000);
    expect(events).toHaveLength(count);
  });

  it('reports a load failure instead of an empty page', async () => {
    const events: Array<Record<string, unknown>> = [];
    const panel = new PhoneControlSettingsPanel({
      api: { getJson: async () => { throw new BackendHttpError(503, 'GET', '/x', '{"detail":"Work from Anywhere is not available in this build"}'); } } as unknown as BackendApiClient,
      emit: (_w, _h, event) => void events.push(event),
      confirmDestructive: async () => true,
      pickFolder: async () => null,
      openExternal: async () => undefined,
    });
    await panel.handleReady('w');
    expect(events).toEqual([{ type: 'loadError', message: 'Failed to load Work from Anywhere: Work from Anywhere is not available in this build' }]);
  });

  it('saves a setting, refreshes, and answers with success', async () => {
    const { panel, calls, events } = harness();
    await panel.handleReady('w');
    await panel.handleIntent('w', 'b', { type: 'requestUpdateSettings', requestId: 'q1', patch: { trustFolderAccess: true } });
    expect(calls).toContain('PUT /api/v1/substrate/settings {"trust_folder_access":true}');
    expect(results(events)).toEqual([{ type: 'intentResult', requestId: 'q1', status: 'success' }]);
    panel.handleSettingsClosed();
  });

  it('surfaces the backend reason when saving fails', async () => {
    const { panel, events } = harness({ failWith: new BackendHttpError(422, 'PUT', '/x', '{"detail":"Unknown storage location"}') });
    await panel.handleReady('w');
    await panel.handleIntent('w', 'b', { type: 'requestUpdateSettings', requestId: 'q2', patch: { enabled: true } });
    expect(results(events)).toEqual([{ type: 'intentResult', requestId: 'q2', status: 'error', message: 'Failed to save the setting: Unknown storage location' }]);
    panel.handleSettingsClosed();
  });

  it('ignores intents without a request id and malformed arguments', async () => {
    const { panel, calls, events } = harness();
    await panel.handleReady('w');
    const before = calls.length;
    await panel.handleIntent('w', 'b', { type: 'requestUpdateSettings', patch: { enabled: true } });
    await panel.handleIntent('w', 'b', { type: 'requestUpdateSettings', requestId: 'q', patch: { enabled: 'x' } });
    await panel.handleIntent('w', 'b', { type: 'requestStartPairing', requestId: 'q', trustLevel: 'anyone' });
    await panel.handleIntent('w', 'b', { type: 'requestRevokeDevice', requestId: 'q' });
    await panel.handleIntent('w', 'b', { type: 'requestConfirmPairing', requestId: 'q', pairingRequestId: '' });
    await panel.handleIntent('w', 'b', { type: 'somethingElse', requestId: 'q' });
    expect(calls).toHaveLength(before);
    expect(results(events)).toEqual([]);
    panel.handleSettingsClosed();
  });

  it('chooses a folder, and treats a canceled picker as a quiet success without a request', async () => {
    const chosen = harness();
    await chosen.panel.handleReady('w');
    await chosen.panel.handleIntent('w', 'b', { type: 'requestChooseFolder', requestId: 'f1' });
    expect(chosen.calls).toContain('PUT /api/v1/substrate/settings {"local_folder_path":"/Users/me/Dropbox/Basil"}');
    chosen.panel.handleSettingsClosed();
    const canceled = harness({ folder: null });
    await canceled.panel.handleReady('w');
    const before = canceled.calls.length;
    await canceled.panel.handleIntent('w', 'b', { type: 'requestChooseFolder', requestId: 'f2' });
    expect(canceled.calls).toHaveLength(before);
    expect(results(canceled.events)).toEqual([{ type: 'intentResult', requestId: 'f2', status: 'success' }]);
    canceled.panel.handleSettingsClosed();
  });

  it('starts, confirms, denies and stops pairing through the host-only routes', async () => {
    const { panel, calls } = harness();
    await panel.handleReady('w');
    await panel.handleIntent('w', 'b', { type: 'requestStartPairing', requestId: 'a', trustLevel: 'confirm' });
    await panel.handleIntent('w', 'b', { type: 'requestConfirmPairing', requestId: 'b', pairingRequestId: 'r1' });
    await panel.handleIntent('w', 'b', { type: 'requestDenyPairing', requestId: 'c', pairingRequestId: 'r2' });
    await panel.handleIntent('w', 'b', { type: 'requestStopPairing', requestId: 'd' });
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([
      'POST /api/v1/substrate/pairing/start {"trust_level":"confirm"}',
      'POST /api/v1/substrate/pairing/confirm {"request_id":"r1"}',
      'POST /api/v1/substrate/pairing/deny {"request_id":"r2"}',
      'POST /api/v1/substrate/pairing/stop {}',
    ]);
    panel.handleSettingsClosed();
  });

  it('removes a device only after confirmation', async () => {
    const declined = harness({ confirm: false });
    await declined.panel.handleReady('w');
    await declined.panel.handleIntent('w', 'b', { type: 'requestRevokeDevice', requestId: 'x', peerId: 'p/0', displayName: 'Old phone' });
    expect(declined.calls.some((call) => call.includes('revoke'))).toBe(false);
    declined.panel.handleSettingsClosed();
    const approved = harness();
    await approved.panel.handleReady('w');
    await approved.panel.handleIntent('w', 'b', { type: 'requestRevokeDevice', requestId: 'x', peerId: 'p/0', displayName: 'Old phone' });
    expect(approved.calls).toContain('POST /api/v1/substrate/peers/p%2F0/revoke {}');
    approved.panel.handleSettingsClosed();
  });

  it('opens only a dropbox.com sign-in page, and disconnects only after confirmation', async () => {
    const { panel, calls, opened } = harness();
    await panel.handleReady('w');
    await panel.handleIntent('w', 'b', { type: 'requestConnectDropbox', requestId: 'd1' });
    expect(opened).toEqual(['https://www.dropbox.com/oauth2/authorize?x=1']);
    await panel.handleIntent('w', 'b', { type: 'requestDisconnectDropbox', requestId: 'd2' });
    expect(calls).toContain('POST /api/v1/substrate/dropbox/disconnect {}');
    panel.handleSettingsClosed();
  });

  it('maps the Google Drive status without ever carrying a secret, and accepts the Google patch keys', () => {
    const payload = phoneControlPayload({ ...rawStatus, settings: { ...rawStatus.settings, google_client_secret: 'leak' }, google_drive: { ...rawStatus.google_drive, google_client_secret: 'leak' } }) as Record<string, any>;
    expect(payload.settings.googleClientId).toBe('gid');
    expect(payload.dropbox).toEqual({ signedIn: false, builtIn: true, usingOwnApp: false, state: 'idle', detail: '' });
    expect(payload.googleDrive).toEqual({ signedIn: true, hasSecret: true, builtIn: true, usingOwnApp: false, state: 'connected', detail: '' });
    expect(JSON.stringify(payload)).not.toContain('leak');
    expect(settingsPatchBody({ transport: 'google_drive', googleClientId: 'abc', googleClientSecret: 's' })).toEqual({ transport: 'google_drive', google_client_id: 'abc', google_client_secret: 's' });
    expect(settingsPatchBody({ googleClientSecret: 5 })).toBeNull();
  });

  it('opens only an accounts.google.com sign-in page, and disconnects Google Drive only after confirmation', async () => {
    const { panel, calls, opened } = harness();
    await panel.handleReady('w');
    await panel.handleIntent('w', 'b', { type: 'requestConnectGoogleDrive', requestId: 'g1' });
    expect(opened).toEqual(['https://accounts.google.com/o/oauth2/v2/auth?x=1']);
    await panel.handleIntent('w', 'b', { type: 'requestDisconnectGoogleDrive', requestId: 'g2' });
    expect(calls).toContain('POST /api/v1/substrate/google-drive/disconnect {}');
    const declined = harness({ confirm: false });
    await declined.panel.handleReady('w');
    await declined.panel.handleIntent('w', 'b', { type: 'requestDisconnectGoogleDrive', requestId: 'g3' });
    expect(declined.calls.some((call) => call.includes('google-drive/disconnect'))).toBe(false);
    panel.handleSettingsClosed();
    declined.panel.handleSettingsClosed();
  });

  it('refuses to open a Google Drive address that is not Google', async () => {
    const opened: string[] = [];
    const events: Array<Record<string, unknown>> = [];
    const panel = new PhoneControlSettingsPanel({
      api: { getJson: async () => rawStatus, postJson: async () => ({ authorize_url: 'https://www.dropbox.com/x' }) } as unknown as BackendApiClient,
      emit: (_w, _h, event) => void events.push(event),
      confirmDestructive: async () => true,
      pickFolder: async () => null,
      openExternal: async (url) => void opened.push(url),
    });
    await panel.handleReady('w');
    await panel.handleIntent('w', 'b', { type: 'requestConnectGoogleDrive', requestId: 'g1' });
    expect(opened).toEqual([]);
    expect(results(events)[0]).toMatchObject({ status: 'error', message: expect.stringContaining('unexpected') });
    panel.handleSettingsClosed();
  });

  it('refuses to open an address that is not Dropbox', async () => {
    const opened: string[] = [];
    const events: Array<Record<string, unknown>> = [];
    const panel = new PhoneControlSettingsPanel({
      api: { getJson: async () => rawStatus, postJson: async () => ({ authorize_url: 'https://evil.example/' }) } as unknown as BackendApiClient,
      emit: (_w, _h, event) => void events.push(event),
      confirmDestructive: async () => true,
      pickFolder: async () => null,
      openExternal: async (url) => void opened.push(url),
    });
    await panel.handleReady('w');
    await panel.handleIntent('w', 'b', { type: 'requestConnectDropbox', requestId: 'd1' });
    expect(opened).toEqual([]);
    expect(results(events)[0]).toMatchObject({ status: 'error', message: expect.stringContaining('unexpected') });
    panel.handleSettingsClosed();
  });
});
