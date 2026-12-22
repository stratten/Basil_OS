import type { BackendApiClient } from '../backend/backendApiClient';
import type { CredentialVault, LoginKeychainAccess, StoredAccountCredentials } from './credentialVault';
import { AuthClient, AuthError, type AuthTokens, type AuthUser } from './authClient';

export type ApiKeyPreference = 'basil_cloud' | 'app_keys' | 'trial' | 'own_keys' | 'local';
const API_KEY_PREFERENCES: readonly ApiKeyPreference[] = ['basil_cloud', 'app_keys', 'trial', 'own_keys', 'local'];

export function parseApiKeyPreference(value: unknown): ApiKeyPreference | null {
  return typeof value === 'string' && (API_KEY_PREFERENCES as readonly string[]).includes(value) ? (value as ApiKeyPreference) : null;
}

export function isBasilCloudAlias(preference: ApiKeyPreference): boolean {
  return preference === 'basil_cloud' || preference === 'app_keys' || preference === 'trial';
}

function normalizedForStorage(preference: ApiKeyPreference): ApiKeyPreference {
  return isBasilCloudAlias(preference) ? 'basil_cloud' : preference;
}

/** The standalone Keychain items the account lived in before it moved into the vault; read once to migrate, then removed. */
export const STANDALONE_ACCOUNT_KEY = 'com.basil.account';
const LEGACY_ACCESS_TOKEN_KEY = 'com.basil.accessToken';
const LEGACY_REFRESH_TOKEN_KEY = 'com.basil.refreshToken';
const LEGACY_PAYMENT_METHOD_KEY = 'com.basil.hasPaymentMethod';

function decodeStoredAccount(raw: string): StoredAccountCredentials | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAccountCredentials>;
    if (typeof parsed.accessToken === 'string' && typeof parsed.refreshToken === 'string' && typeof parsed.hasPaymentMethod === 'boolean') {
      return { accessToken: parsed.accessToken, refreshToken: parsed.refreshToken, hasPaymentMethod: parsed.hasPaymentMethod };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Port of `AccountCredentialStore` over `VaultAccountItems`: the first `load()` is the only one that reads the Keychain. A vault that cannot be read still lets a standalone account item answer, so a denied prompt does not sign the person out; a standalone item is only deleted once the vault holds its copy.
 */
export class AccountCredentialStore {
  private loaded = false;
  private cached: StoredAccountCredentials | null = null;
  private loading: Promise<StoredAccountCredentials | null> | null = null;

  constructor(private readonly vault: CredentialVault, private readonly keychain: LoginKeychainAccess) {}

  async load(): Promise<StoredAccountCredentials | null> {
    if (this.loaded) return this.cached;
    this.loading ??= this.readOnce().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  async save(accessToken: string, refreshToken: string, hasPaymentMethod: boolean): Promise<void> {
    await this.persist({ accessToken, refreshToken, hasPaymentMethod });
    await this.deleteItems([STANDALONE_ACCOUNT_KEY, LEGACY_ACCESS_TOKEN_KEY, LEGACY_REFRESH_TOKEN_KEY, LEGACY_PAYMENT_METHOD_KEY]);
  }

  async updateHasPaymentMethod(hasPaymentMethod: boolean): Promise<void> {
    const current = await this.load();
    if (!current || current.hasPaymentMethod === hasPaymentMethod) return;
    await this.persist({ ...current, hasPaymentMethod }).catch(() => {});
  }

  async clear(): Promise<void> {
    this.loaded = true;
    this.cached = null;
    await this.vault.update((contents) => {
      contents.account = null;
    }).catch(() => {});
    await this.deleteItems([STANDALONE_ACCOUNT_KEY, LEGACY_ACCESS_TOKEN_KEY, LEGACY_REFRESH_TOKEN_KEY, LEGACY_PAYMENT_METHOD_KEY]);
  }

  private async readOnce(): Promise<StoredAccountCredentials | null> {
    const contents = await this.vault.load();
    this.loaded = true;
    if (contents?.account) {
      this.cached = contents.account;
      return this.cached;
    }
    const standalone = await this.readItem(STANDALONE_ACCOUNT_KEY);
    const fromStandalone = standalone === null ? null : decodeStoredAccount(standalone);
    if (fromStandalone) {
      this.cached = fromStandalone;
      if (contents && (await this.tryPersist(fromStandalone))) await this.deleteItems([STANDALONE_ACCOUNT_KEY]);
      return this.cached;
    }
    if (!contents) return null;
    const accessToken = await this.readItem(LEGACY_ACCESS_TOKEN_KEY);
    const refreshToken = accessToken === null ? null : await this.readItem(LEGACY_REFRESH_TOKEN_KEY);
    if (accessToken === null || refreshToken === null) return null;
    const legacy = { accessToken, refreshToken, hasPaymentMethod: (await this.readItem(LEGACY_PAYMENT_METHOD_KEY)) === 'true' };
    this.cached = legacy;
    if (await this.tryPersist(legacy)) await this.deleteItems([LEGACY_ACCESS_TOKEN_KEY, LEGACY_REFRESH_TOKEN_KEY, LEGACY_PAYMENT_METHOD_KEY]);
    return legacy;
  }

  private async persist(credentials: StoredAccountCredentials): Promise<void> {
    await this.vault.update((contents) => {
      contents.account = credentials;
    });
    this.loaded = true;
    this.cached = credentials;
  }

  private async tryPersist(credentials: StoredAccountCredentials): Promise<boolean> {
    try {
      await this.persist(credentials);
      return true;
    } catch {
      return false;
    }
  }

  private async readItem(key: string): Promise<string | null> {
    try {
      const result = await this.keychain.read(key);
      return result.status === 'found' ? result.value : null;
    } catch {
      return null;
    }
  }

  private async deleteItems(keys: string[]): Promise<void> {
    if (!this.keychain.delete) return;
    for (const key of keys) await this.keychain.delete(key).catch(() => {});
  }
}

export type AuthState = 'unauthenticated' | 'loading' | 'authenticated';
const OAUTH_FLOW_TIMEOUT_MS = 5 * 60 * 1000;

/** Port of `AuthService` with `APIKeyPreferenceManager`: the account session, kept in the vault and mirrored to the backend's `/settings/auth`. */
export class AuthService {
  state: AuthState = 'unauthenticated';
  currentUser: AuthUser | null = null;
  hasPaymentMethod = false;
  preference: ApiKeyPreference = 'local';
  private oauthFlowInProgress = false;
  private oauthTimer: ReturnType<typeof setTimeout> | null = null;
  private restoring: Promise<void> | null = null;
  private preferenceLoading: Promise<void> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly api: BackendApiClient, private readonly store: AccountCredentialStore, private readonly client = new AuthClient()) {}

  get isAuthenticated(): boolean {
    return this.state === 'authenticated';
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The preference needs no Keychain access, so it loads on its own; the session restore (which reads the Keychain) runs on the first `ensureSession()`. */
  ensurePreferenceLoaded(): Promise<void> {
    this.preferenceLoading ??= this.loadPreference();
    return this.preferenceLoading;
  }

  ensureSession(): Promise<void> {
    this.restoring ??= this.restoreSession();
    return this.restoring;
  }

  setPreference(preference: ApiKeyPreference): void {
    this.preference = normalizedForStorage(preference);
    this.notify();
    void this.api.putJson('/settings/auth', { api_key_preference: this.preference }).catch(() => {});
  }

  async register(email: string, password: string): Promise<void> {
    await this.signIn(() => this.client.register(email, password));
  }

  async login(email: string, password: string): Promise<void> {
    await this.signIn(() => this.client.login(email, password));
  }

  /** Marks an OAuth flow in progress so the backend sync cannot clear the session while the browser is open; the flag clears itself after five minutes. */
  async getGoogleAuthUrl(): Promise<string> {
    this.oauthFlowInProgress = true;
    if (this.oauthTimer) clearTimeout(this.oauthTimer);
    this.oauthTimer = setTimeout(() => {
      this.oauthFlowInProgress = false;
    }, OAUTH_FLOW_TIMEOUT_MS);
    try {
      const url = await this.client.startGoogleAuth();
      new URL(url);
      return url;
    } catch (error) {
      this.oauthFlowInProgress = false;
      throw error instanceof AuthError ? error : AuthError.network('Invalid authorization URL');
    }
  }

  async completeOAuthWithTokens(tokens: AuthTokens): Promise<void> {
    this.setState('loading');
    try {
      await this.store.save(tokens.accessToken, tokens.refreshToken, this.hasPaymentMethod);
      await this.adoptUser(await this.client.getCurrentUser(tokens.accessToken));
      this.oauthFlowInProgress = false;
      this.setState('authenticated');
      await this.syncAuthSettingsToBackend();
    } catch (error) {
      this.oauthFlowInProgress = false;
      this.setState('unauthenticated');
      await this.syncAuthSettingsToBackend();
      throw error;
    }
  }

  async logout(): Promise<void> {
    const token = await this.getAccessToken();
    if (token) await this.client.logout(token).catch(() => {});
    await this.store.clear();
    this.currentUser = null;
    this.hasPaymentMethod = false;
    this.setState('unauthenticated');
    await this.syncAuthSettingsToBackend();
  }

  /** Only a confirmed deletion clears the session; a blocked one leaves the person signed in so they can resolve it. */
  async deleteAccount(): Promise<void> {
    const token = await this.getAccessToken();
    if (!token) throw AuthError.notAuthenticated();
    await this.client.deleteAccount(token);
    await this.store.clear();
    this.currentUser = null;
    this.hasPaymentMethod = false;
    this.setState('unauthenticated');
    await this.syncAuthSettingsToBackend();
  }

  async getAccessToken(): Promise<string | null> {
    return (await this.store.load())?.accessToken ?? null;
  }

  /** Re-reads the account; the backend sync is also what lets the backend's eligibility check see it. */
  async refreshUserData(): Promise<void> {
    const token = await this.getAccessToken();
    if (!token) throw AuthError.notAuthenticated();
    await this.adoptUser(await this.client.getCurrentUser(token));
    this.notify();
    await this.syncAuthSettingsToBackend();
  }

  get authClient(): AuthClient {
    return this.client;
  }

  private async signIn(obtain: () => Promise<AuthTokens>): Promise<void> {
    this.setState('loading');
    try {
      const tokens = await obtain();
      await this.store.save(tokens.accessToken, tokens.refreshToken, this.hasPaymentMethod);
      await this.adoptUser(await this.client.getCurrentUser(tokens.accessToken));
      this.setState('authenticated');
      await this.syncAuthSettingsToBackend();
    } catch (error) {
      this.setState('unauthenticated');
      await this.syncAuthSettingsToBackend();
      throw error;
    }
  }

  private async adoptUser(user: AuthUser): Promise<void> {
    this.currentUser = user;
    this.hasPaymentMethod = user.hasPaymentMethod;
    await this.store.updateHasPaymentMethod(user.hasPaymentMethod);
  }

  private async loadPreference(): Promise<void> {
    try {
      const response = (await this.api.getJson('/settings/auth')) as { settings?: { api_key_preference?: unknown } };
      const loaded = parseApiKeyPreference(response?.settings?.api_key_preference);
      if (loaded) {
        this.preference = normalizedForStorage(loaded);
        this.notify();
      }
    } catch {
      // The default preference stands until the backend answers.
    }
  }

  private async restoreSession(): Promise<void> {
    await this.ensurePreferenceLoaded();
    const stored = await this.store.load();
    if (!stored) {
      this.hasPaymentMethod = false;
      this.setState('unauthenticated');
      return;
    }
    this.setState('loading');
    try {
      await this.adoptUser(await this.client.getCurrentUser(stored.accessToken));
      this.setState('authenticated');
      await this.syncAuthSettingsToBackend();
    } catch {
      try {
        const tokens = await this.client.refreshToken(stored.refreshToken);
        await this.store.save(tokens.accessToken, tokens.refreshToken, this.hasPaymentMethod);
        await this.adoptUser(await this.client.getCurrentUser(tokens.accessToken));
        this.setState('authenticated');
        await this.syncAuthSettingsToBackend();
      } catch {
        await this.store.clear();
        this.setState('unauthenticated');
        await this.syncAuthSettingsToBackend();
      }
    }
  }

  private async syncAuthSettingsToBackend(): Promise<void> {
    if (this.oauthFlowInProgress) return;
    try {
      const body: Record<string, unknown> = { api_key_preference: this.preference, is_authenticated: this.isAuthenticated };
      if (this.currentUser) body.user_email = this.currentUser.email;
      await this.api.putJson('/settings/auth', body);
      const token = this.isAuthenticated ? await this.getAccessToken() : null;
      if (token) await this.api.postJson('/settings/auth/token', { access_token: token });
      else await this.api.deleteJson('/settings/auth/token');
    } catch {
      // The backend keeps its last auth settings; the next change syncs again.
    }
  }

  private setState(state: AuthState): void {
    this.state = state;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
