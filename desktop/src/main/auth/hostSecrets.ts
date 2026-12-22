import { CredentialVault, CredentialVaultUnreadableError } from './credentialVault';

export type SendText = (message: Record<string, unknown>) => void;

/**
 * The secrets the backend asks the host for over `/ws`, all kept in the client's one Keychain vault: the account access token (`handleAuthTokenRequest`), provider API keys (`WebSocketService_ProviderKeys`), and MCP connection tokens (`WebSocketService_MCP` + `MCPTokenStore`). Values are never logged.
 */
export class HostSecretResponder {
  /** Correlation ids of provider-key snapshots already answered; the backend repeats a request while it waits. */
  private answeredSnapshotIds: string[] = [];

  constructor(private readonly vault: CredentialVault) {}

  async handleAuthTokenRequest(json: Record<string, unknown>, send: SendText): Promise<void> {
    const requestId = json.request_id;
    if (typeof requestId !== 'string') return;
    const contents = await this.vault.load();
    send({ type: 'auth_token_response', request_id: requestId, access_token: contents?.account?.accessToken ?? null });
  }

  async handleProviderKeysRequest(json: Record<string, unknown>, send: SendText): Promise<void> {
    const correlationId = json.correlation_id;
    if (typeof correlationId !== 'string') return;
    if (this.answeredSnapshotIds.includes(correlationId)) return;
    this.answeredSnapshotIds.push(correlationId);
    if (this.answeredSnapshotIds.length > 16) this.answeredSnapshotIds.shift();
    const contents = await this.vault.load();
    send(
      contents
        ? { type: 'provider_keys_snapshot', correlation_id: correlationId, status: 'ok', keys: contents.providerKeys }
        : { type: 'provider_keys_snapshot', correlation_id: correlationId, status: 'unavailable', keys: {} },
    );
  }

  async handleProviderKeyStore(json: Record<string, unknown>, send: SendText): Promise<void> {
    const correlationId = json.correlation_id;
    if (typeof correlationId !== 'string') return;
    const name = json.name;
    const value = json.value;
    if (typeof name !== 'string' || !name || typeof value !== 'string' || !value) {
      send(providerKeyResult(correlationId, false, 'bad_request'));
      return;
    }
    try {
      await this.vault.update((contents) => {
        contents.providerKeys[name] = value;
      });
      send(providerKeyResult(correlationId, true));
    } catch (error) {
      send(providerKeyResult(correlationId, false, error instanceof CredentialVaultUnreadableError ? 'vault_unreadable' : 'write_failed'));
    }
  }

  async handleProviderKeyDelete(json: Record<string, unknown>, send: SendText): Promise<void> {
    const correlationId = json.correlation_id;
    if (typeof correlationId !== 'string') return;
    const name = json.name;
    if (typeof name !== 'string' || !name) {
      send(providerKeyResult(correlationId, false, 'bad_request'));
      return;
    }
    const contents = await this.vault.load();
    if (!contents) {
      send(providerKeyResult(correlationId, false, 'vault_unreadable'));
      return;
    }
    if (contents.providerKeys[name] === undefined) {
      send(providerKeyResult(correlationId, true));
      return;
    }
    try {
      await this.vault.update((next) => {
        delete next.providerKeys[name];
      });
      send(providerKeyResult(correlationId, true));
    } catch {
      send(providerKeyResult(correlationId, false, 'write_failed'));
    }
  }

  /** Every backend push is a complete grant, so a missing refresh token clears a stored one. */
  async handleMcpTokenStore(json: Record<string, unknown>): Promise<void> {
    const connectionId = json.connection_id;
    const accessToken = json.access_token;
    if (typeof connectionId !== 'string' || typeof accessToken !== 'string') return;
    const refreshToken = typeof json.refresh_token === 'string' ? json.refresh_token : null;
    await this.storeConnectionToken(connectionId, accessToken, refreshToken).catch(() => {});
  }

  async handleMcpTokenRequest(json: Record<string, unknown>, send: SendText): Promise<void> {
    const connectionId = json.connection_id;
    const correlationId = json.correlation_id;
    if (typeof connectionId !== 'string' || typeof correlationId !== 'string') return;
    const includeRefreshToken = json.include_refresh_token === true;
    const cachedEntry = this.vault.cachedContents?.connections[connectionId];
    if (!cachedEntry) {
      send({ type: 'mcp_token_user_action_waiting', correlation_id: correlationId, connection_id: connectionId, message: 'Keychain access required' });
    }
    const entry = (await this.vault.load())?.connections[connectionId];
    const response: Record<string, unknown> = {
      type: 'mcp_token_response',
      correlation_id: correlationId,
      connection_id: connectionId,
      access_token: entry?.access ?? null,
    };
    if (includeRefreshToken) response.refresh_token = entry?.refresh ?? null;
    send(response);
  }

  async handleMcpTokenDelete(json: Record<string, unknown>): Promise<void> {
    const connectionId = json.connection_id;
    if (typeof connectionId !== 'string') return;
    await this.deleteConnectionToken(connectionId).catch(() => {});
  }

  storeConnectionToken(connectionId: string, accessToken: string, refreshToken: string | null): Promise<void> {
    return this.vault.update((contents) => {
      contents.connections[connectionId] = refreshToken ? { access: accessToken, refresh: refreshToken } : { access: accessToken };
    });
  }

  async hasConnectionToken(connectionId: string): Promise<boolean> {
    return Boolean((await this.vault.load())?.connections[connectionId]?.access);
  }

  async deleteConnectionToken(connectionId: string): Promise<void> {
    const contents = await this.vault.load();
    if (!contents || contents.connections[connectionId] === undefined) return;
    await this.vault.update((next) => {
      delete next.connections[connectionId];
    });
  }
}

function providerKeyResult(correlationId: string, ok: boolean, error?: string): Record<string, unknown> {
  return { type: 'provider_key_result', correlation_id: correlationId, ok, ...(error ? { error } : {}) };
}
