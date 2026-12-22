import { describe, expect, it } from 'vitest';
import type { AuthService } from '../auth/authService';
import { AccountSettingsPanel, accountStateEvent, formatTokenTotal, formatUsagePeriod } from './accountPanel';

function fakeAuth(overrides: Partial<Record<string, unknown>> = {}) {
  const listeners = new Set<() => void>();
  const auth = {
    state: 'unauthenticated',
    isAuthenticated: false,
    currentUser: null as null | { email: string; subscriptionStatus: string },
    hasPaymentMethod: false,
    preference: 'local',
    sessionLoads: 0,
    onChange: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
    ensurePreferenceLoaded: async () => {},
    async ensureSession() {
      auth.sessionLoads += 1;
    },
    setPreference(value: string) {
      auth.preference = value === 'app_keys' ? 'basil_cloud' : value;
    },
    login: async () => {
      Object.assign(auth, { state: 'authenticated', isAuthenticated: true, currentUser: { email: 'a@b.co', subscriptionStatus: 'active' }, hasPaymentMethod: true });
    },
    register: async () => {},
    logout: async () => {
      Object.assign(auth, { isAuthenticated: false, currentUser: null, hasPaymentMethod: false });
    },
    deleteAccount: async () => {
      throw new Error('Pay the outstanding balance first.');
    },
    getGoogleAuthUrl: async () => 'https://accounts.example/o',
    getAccessToken: async () => (auth.isAuthenticated ? 'at' : null),
    authClient: {
      getPaymentMethod: async () => ({ hasPaymentMethod: true, cardBrand: 'VISA', cardLast4: '4242', cardExpMonth: 4, cardExpYear: 2030 }),
      getCurrentUsage: async () => ({ periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'), totalCostUsd: 1.5, totalInputTokens: 1000, totalOutputTokens: 500, eventsCount: 2, usageByModel: { zeta: { inputTokens: 1, outputTokens: 1, costUsd: 1 }, alpha: { inputTokens: 1, outputTokens: 1, costUsd: 0.5 } } }),
    },
    notify: () => listeners.forEach((listener) => listener()),
    ...overrides,
  };
  return auth;
}

function harness() {
  const auth = fakeAuth();
  const events: Array<Record<string, unknown>> = [];
  const opened: string[] = [];
  const panel = new AccountSettingsPanel({ api: {} as never, emit: (_w, _h, event) => void events.push(event), auth: auth as unknown as AuthService, openExternal: async (url) => void opened.push(url) });
  return { auth, events, opened, panel };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');

describe('account formatting', () => {
  it('formats the usage period in UTC and token totals as Swift does', () => {
    expect(formatUsagePeriod(new Date('2026-12-01T00:00:00Z'), new Date('2026-12-31T23:00:00Z'))).toBe('Dec 1 - Dec 31');
    expect(formatTokenTotal(999)).toBe('999');
    expect(formatTokenTotal(1500)).toBe('1.5K');
    expect(formatTokenTotal(2_500_000)).toBe('2.5M');
  });

  it('describes Basil Cloud eligibility before and after the auth state loads', () => {
    const base = { hasLoadedAuthState: false, isAuthenticated: false, userEmail: '', subscriptionStatus: '', hasPaymentMethod: false, cardBrand: '', cardLast4: '', cardExpMonth: 0, cardExpYear: 0, isLoadingUsage: false, periodStart: new Date(0), periodEnd: new Date(0), totalCostUsd: 0, totalInputTokens: 0, totalOutputTokens: 0, usageByModel: {}, apiKeyPreference: 'trial' as const };
    expect(accountStateEvent('init', base)).toMatchObject({ protocolVersion: 1, basilCloudSelected: true, basilCloudBadge: 'Account required', cardExpiration: '' });
    expect(accountStateEvent('snapshot', { ...base, hasLoadedAuthState: true, isAuthenticated: true })).toMatchObject({ basilCloudBadge: 'Setup required', basilCloudDescription: 'Add a payment method to continue with Basil Cloud.' });
  });
});

describe('AccountSettingsPanel', () => {
  it('loads the session on ready and fills card and usage after sign-in', async () => {
    const h = harness();
    await h.panel.handleReady('settings');
    expect(h.auth.sessionLoads).toBe(1);
    expect(h.events[0]).toMatchObject({ type: 'init', isAuthenticated: false, basilCloudBadge: 'Setup required' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestSignup', requestId: 'r0', email: 'a', password: 'short', confirmPassword: 'other' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestSignup', requestId: 'r1', email: 'a', password: 'short', confirmPassword: 'short' });
    expect(results(h.events).map((e) => e.message)).toEqual(["Passwords don't match", 'Password must be at least 8 characters']);
    await h.panel.handleIntent('settings', 'b', { type: 'requestLogin', requestId: 'r2', email: 'a@b.co', password: 'password1' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestRefreshPaymentAndUsage', requestId: 'r3' });
    expect(h.events.at(-1)).toMatchObject({ type: 'snapshot', isAuthenticated: true, userEmail: 'a@b.co', cardBrand: 'Visa', cardExpiration: '4/2030', totalCostFormatted: '$1.50', totalTokensFormatted: '1.5K', usageByModel: [{ model: 'alpha', costUsd: 0.5 }, { model: 'zeta', costUsd: 1 }] });
  });

  it('opens the browser for Google and payment, and reports a blocked deletion verbatim', async () => {
    const h = harness();
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'b', { type: 'requestGoogleSignIn', requestId: 'g' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestPaymentSetup', requestId: 'p' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestDeleteAccount', requestId: 'd' });
    await h.panel.handleIntent('settings', 'b', { type: 'requestSetApiKeyPreference', requestId: 'x', preference: 'nonsense' });
    expect(h.opened).toEqual(['https://accounts.example/o', 'https://basilauthservice-production.up.railway.app/web/payment']);
    expect(results(h.events).map((e) => [e.status, e.message])).toEqual([
      ['success', 'Complete sign-in in your browser, then return here.'],
      ['success', "Opened payment setup in your browser. Refresh below once you're done."],
      ['error', 'Pay the outstanding balance first.'],
      ['error', 'Unrecognized preference.'],
    ]);
  });

  it('pushes a snapshot when a browser sign-in completes', async () => {
    const h = harness();
    await h.panel.handleReady('settings');
    Object.assign(h.auth, { isAuthenticated: true, currentUser: { email: 'g@b.co', subscriptionStatus: 'active' }, hasPaymentMethod: true });
    h.auth.notify();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(h.events.filter((e) => e.type === 'snapshot').at(-1)).toMatchObject({ isAuthenticated: true, userEmail: 'g@b.co', cardLast4: '4242', basilCloudBadge: 'Billing ready' });
  });
});
