import { describe, expect, it } from 'vitest';
import type { BackendApiClient } from '../backend/backendApiClient';
import { CredentialVault, CREDENTIAL_VAULT_KEY, type LoginKeychainAccess, type LoginKeychainReadResult } from './credentialVault';
import { parseBasilUrl, handleBasilUrl } from '../app/basilUrlScheme';
import { AuthClient, AuthError, parseAuthDate, type AuthFetch } from './authClient';
import { AccountCredentialStore, AuthService, STANDALONE_ACCOUNT_KEY } from './authService';

function memoryKeychain(initial: Record<string, string> = {}, unreadable = new Set<string>()) {
  const items = new Map(Object.entries(initial));
  const access: LoginKeychainAccess = {
    read: async (key): Promise<LoginKeychainReadResult> => (unreadable.has(key) ? { status: 'unreadable' } : items.has(key) ? { status: 'found', value: items.get(key)! } : { status: 'missing' }),
    write: async (key, value) => void items.set(key, value),
    delete: async (key) => void items.delete(key),
  };
  return { items, access };
}

const user = { id: 'u1', email: 'a@b.co', created_at: '2026-12-01 10:00:00.123', subscription_status: 'active', has_payment_method: true };
const tokens = { access_token: 'at', refresh_token: 'rt', token_type: 'bearer', expires_in: 900 };

function authFetch(routes: Record<string, (init: RequestInit) => { status: number; body: unknown }>) {
  const calls: string[] = [];
  const impl: AuthFetch = async (url, init) => {
    const route = `${init.method} ${new URL(url).pathname}`;
    calls.push(route);
    const handler = routes[route];
    if (!handler) return new Response('{}', { status: 404 });
    const { status, body } = handler(init);
    return new Response(JSON.stringify(body), { status });
  };
  return { impl, calls };
}

function backend() {
  const calls: string[] = [];
  const api = {
    getJson: async (p: string) => (calls.push(`GET ${p}`), { settings: { api_key_preference: 'app_keys' } }),
    putJson: async (p: string, body: unknown) => void calls.push(`PUT ${p} ${JSON.stringify(body)}`),
    postJson: async (p: string, body: unknown) => void calls.push(`POST ${p} ${JSON.stringify(body)}`),
    deleteJson: async (p: string) => void calls.push(`DELETE ${p}`),
  } as unknown as BackendApiClient;
  return { api, calls };
}

describe('auth client', () => {
  it('reads ISO and PostgreSQL dates', () => {
    expect(parseAuthDate('2026-12-15T13:22:02.425Z').toISOString()).toBe('2026-12-15T13:22:02.425Z');
    expect(parseAuthDate('2026-12-15 13:22:02').toISOString()).toBe('2026-12-15T13:22:02.000Z');
    expect(() => parseAuthDate('yesterday')).toThrow(AuthError);
  });

  it('maps login and deletion failures to the Swift messages', async () => {
    const { impl } = authFetch({
      'POST /auth/login/email': () => ({ status: 200, body: { error: 'Invalid credentials' } }),
      'DELETE /account': () => ({ status: 400, body: { error: 'billing', message: 'Pay the outstanding balance first.' } }),
      'GET /auth/me': () => ({ status: 402, body: {} }),
    });
    const client = new AuthClient(impl);
    await expect(client.login('a', 'b')).rejects.toThrow('Invalid email or password');
    await expect(client.deleteAccount('t')).rejects.toThrow('Pay the outstanding balance first.');
    await expect(client.getCurrentUser('t')).rejects.toThrow('Payment method required');
  });
});

describe('account credential store', () => {
  it('moves a standalone account item into the vault and removes it', async () => {
    const stored = { accessToken: 'a', refreshToken: 'r', hasPaymentMethod: false };
    const { items, access } = memoryKeychain({ [STANDALONE_ACCOUNT_KEY]: JSON.stringify(stored) });
    const store = new AccountCredentialStore(new CredentialVault(access), access);
    expect(await store.load()).toEqual(stored);
    expect(items.has(STANDALONE_ACCOUNT_KEY)).toBe(false);
    expect(JSON.parse(items.get(CREDENTIAL_VAULT_KEY)!).account).toEqual(stored);
  });

  it('keeps the standalone item when the vault cannot be read', async () => {
    const stored = { accessToken: 'a', refreshToken: 'r', hasPaymentMethod: true };
    const { items, access } = memoryKeychain({ [STANDALONE_ACCOUNT_KEY]: JSON.stringify(stored), [CREDENTIAL_VAULT_KEY]: '{}' }, new Set([CREDENTIAL_VAULT_KEY]));
    const store = new AccountCredentialStore(new CredentialVault(access), access);
    expect(await store.load()).toEqual(stored);
    expect(items.has(STANDALONE_ACCOUNT_KEY)).toBe(true);
  });
});

describe('auth service', () => {
  it('signs in, stores the session, and mirrors it to the backend', async () => {
    const { access, items } = memoryKeychain();
    const { impl } = authFetch({ 'POST /auth/login/email': () => ({ status: 200, body: tokens }), 'GET /auth/me': () => ({ status: 200, body: user }) });
    const { api, calls } = backend();
    const service = new AuthService(api, new AccountCredentialStore(new CredentialVault(access), access), new AuthClient(impl));
    await service.ensurePreferenceLoaded();
    expect(service.preference).toBe('basil_cloud');
    await service.login('a@b.co', 'password1');
    expect(service.state).toBe('authenticated');
    expect(JSON.parse(items.get(CREDENTIAL_VAULT_KEY)!).account).toEqual({ accessToken: 'at', refreshToken: 'rt', hasPaymentMethod: true });
    expect(calls).toContain('PUT /settings/auth {"api_key_preference":"basil_cloud","is_authenticated":true,"user_email":"a@b.co"}');
    expect(calls).toContain('POST /settings/auth/token {"access_token":"at"}');
  });

  it('refreshes an expired session on restore and clears it when refresh fails', async () => {
    const { access } = memoryKeychain({ [CREDENTIAL_VAULT_KEY]: JSON.stringify({ version: 2, account: { accessToken: 'old', refreshToken: 'rt', hasPaymentMethod: false }, connections: {}, providerKeys: {} }) });
    let refreshOk = true;
    const { impl } = authFetch({
      'GET /auth/me': (init) => ((init.headers as Record<string, string>).Authorization === 'Bearer at' ? { status: 200, body: user } : { status: 401, body: {} }),
      'POST /auth/refresh': () => (refreshOk ? { status: 200, body: tokens } : { status: 401, body: {} }),
    });
    const service = new AuthService(backend().api, new AccountCredentialStore(new CredentialVault(access), access), new AuthClient(impl));
    await service.ensureSession();
    expect(service.state).toBe('authenticated');
    expect(await service.getAccessToken()).toBe('at');

    const { access: access2 } = memoryKeychain({ [CREDENTIAL_VAULT_KEY]: JSON.stringify({ version: 2, account: { accessToken: 'old', refreshToken: 'rt', hasPaymentMethod: false }, connections: {}, providerKeys: {} }) });
    refreshOk = false;
    const signedOut = new AuthService(backend().api, new AccountCredentialStore(new CredentialVault(access2), access2), new AuthClient(impl));
    await signedOut.ensureSession();
    expect(signedOut.state).toBe('unauthenticated');
    expect(await signedOut.getAccessToken()).toBeNull();
  });

  it('keeps the session when deletion is blocked and skips backend sync during OAuth', async () => {
    const { access } = memoryKeychain();
    const { impl } = authFetch({
      'POST /auth/login/email': () => ({ status: 200, body: tokens }),
      'GET /auth/me': () => ({ status: 200, body: user }),
      'DELETE /account': () => ({ status: 400, body: { error: 'billing', message: 'Blocked' } }),
      'GET /auth/google/start': () => ({ status: 200, body: { authorization_url: 'https://accounts.example/o' } }),
    });
    const { api, calls } = backend();
    const service = new AuthService(api, new AccountCredentialStore(new CredentialVault(access), access), new AuthClient(impl));
    await service.login('a@b.co', 'password1');
    await expect(service.deleteAccount()).rejects.toThrow('Blocked');
    expect(service.state).toBe('authenticated');
    expect(await service.getGoogleAuthUrl()).toBe('https://accounts.example/o');
    const before = calls.length;
    await service.logout();
    expect(calls.length).toBe(before);
  });
});

describe('basil:// URLs', () => {
  it('parses the auth, connection, and Slack callbacks', () => {
    expect(parseBasilUrl('basil://auth/callback?access_token=a&refresh_token=r&expires_in=60')).toEqual({ kind: 'authCallback', tokens: { accessToken: 'a', refreshToken: 'r', tokenType: 'bearer', expiresIn: 60 } });
    expect(parseBasilUrl('basil://auth/callback?access_token=a')).toEqual({ kind: 'ignored' });
    expect(parseBasilUrl('basil://mcp/connection_complete?connection_id=c1')).toEqual({ kind: 'mcpConnectionComplete', info: { connection_id: 'c1', status: 'ok' } });
    expect(parseBasilUrl('basil://mcp/slack_oauth_callback?error=denied&error_description=No')).toEqual({ kind: 'slackOAuthError', message: 'No' });
    expect(parseBasilUrl('basil://mcp/slack_oauth_callback?code=c')).toEqual({ kind: 'slackOAuthError', message: 'Slack did not return a usable authorization code.' });
    expect(parseBasilUrl('https://auth/callback')).toEqual({ kind: 'ignored' });
  });

  it('reports the Slack exchange outcome to the Connections tab', async () => {
    const completions: Array<Record<string, string>> = [];
    const deps = { completeOAuth: async () => {}, connectionCompleted: (info: Record<string, string>) => void completions.push(info) };
    await handleBasilUrl('basil://mcp/slack_oauth_callback?code=c&state=s', { ...deps, completeSlackOAuth: async () => ({ status: 'ok', connection: { id: 'slack-1' } }) });
    await handleBasilUrl('basil://mcp/slack_oauth_callback?code=c&state=s', { ...deps, completeSlackOAuth: async () => { throw new Error('boom'); } });
    expect(completions).toEqual([
      { status: 'ok', connector_id: 'slack', connection_id: 'slack-1' },
      { status: 'error', message: 'Slack sign-in could not be completed: boom', connector_id: 'slack' },
    ]);
  });
});
