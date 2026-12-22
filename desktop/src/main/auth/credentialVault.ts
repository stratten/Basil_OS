/** The one login-Keychain item the client keeps every secret in (`CredentialVault.shared`). */
export const CREDENTIAL_VAULT_KEY = 'com.basil.mcpTokenVault';
const CREDENTIAL_VAULT_VERSION = 2;

export interface StoredAccountCredentials {
  accessToken: string;
  refreshToken: string;
  hasPaymentMethod: boolean;
}

export interface ConnectionEntry {
  access?: string | null;
  refresh?: string | null;
}

export interface CredentialVaultContents {
  version: number;
  account?: StoredAccountCredentials | null;
  connections: Record<string, ConnectionEntry>;
  providerKeys: Record<string, string>;
}

export type LoginKeychainReadResult = { status: 'found'; value: string } | { status: 'missing' } | { status: 'unreadable' };

export interface LoginKeychainAccess {
  read: (key: string) => Promise<LoginKeychainReadResult>;
  write: (key: string, value: string) => Promise<void>;
  delete?: (key: string) => Promise<void>;
}

export class CredentialVaultUnreadableError extends Error {
  constructor() {
    super('Basil could not open its Keychain vault. Quit and reopen Basil, and choose Always Allow when macOS asks to use the Keychain.');
  }
}

function decodeContents(raw: string): CredentialVaultContents | null {
  try {
    const parsed = JSON.parse(raw) as Partial<CredentialVaultContents> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      account: parsed.account ?? null,
      connections: parsed.connections && typeof parsed.connections === 'object' ? parsed.connections : {},
      providerKeys: parsed.providerKeys && typeof parsed.providerKeys === 'object' ? parsed.providerKeys : {},
    };
  } catch {
    return null;
  }
}

/**
 * Port of `CredentialVault`: read once per process and held in memory. A vault that exists but cannot be read or decoded loads as null, is not remembered, and is never overwritten, so a denied Keychain prompt cannot erase the other secrets.
 */
export class CredentialVault {
  private cached: CredentialVaultContents | null = null;
  private loading: Promise<CredentialVaultContents | null> | null = null;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly keychain: LoginKeychainAccess, private readonly vaultKey = CREDENTIAL_VAULT_KEY) {}

  /** The login Keychain the vault lives in, for the few standalone items read once to migrate into it. */
  get keychainAccess(): LoginKeychainAccess {
    return this.keychain;
  }

  get cachedContents(): CredentialVaultContents | null {
    return this.cached;
  }

  async load(): Promise<CredentialVaultContents | null> {
    if (this.cached) return this.cached;
    if (!this.loading) {
      this.loading = (async () => {
        try {
          const result = await this.keychain.read(this.vaultKey);
          if (result.status === 'found') {
            const decoded = decodeContents(result.value);
            if (decoded) this.cached = decoded;
            return decoded;
          }
          if (result.status === 'unreadable') return null;
          this.cached = { version: CREDENTIAL_VAULT_VERSION, account: null, connections: {}, providerKeys: {} };
          return this.cached;
        } catch {
          return null;
        } finally {
          this.loading = null;
        }
      })();
    }
    return this.loading;
  }

  /** Applies a change and writes the whole vault; changes are serialized so two concurrent updates cannot drop one another. */
  update(change: (contents: CredentialVaultContents) => void): Promise<void> {
    const next = this.writes.then(async () => {
      const current = await this.load();
      if (!current) throw new CredentialVaultUnreadableError();
      const copy: CredentialVaultContents = JSON.parse(JSON.stringify(current));
      change(copy);
      copy.version = CREDENTIAL_VAULT_VERSION;
      await this.keychain.write(this.vaultKey, JSON.stringify(copy));
      this.cached = copy;
    });
    this.writes = next.catch(() => {});
    return next;
  }
}
