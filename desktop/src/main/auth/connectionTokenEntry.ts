import type { BackendApiClient } from '../backend/backendApiClient';
import type { HostSecretResponder, SendText } from './hostSecrets';

/** Port of `ConnectionSecretRequest`: a backend request to collect a bearer token in Paprika's overlay. */
export interface ConnectionSecretRequest {
  requestId: string;
  serverUrl: string;
  friendlyName: string;
  description: string | null;
  existingNames: string[];
  alreadyConnectedAs: string | null;
}

/** Nil unless the message names a request and a plain https address with a host and no credentials. */
export function parseConnectionSecretRequest(json: Record<string, unknown>): ConnectionSecretRequest | null {
  const requestId = json.request_id;
  const serverUrl = json.server_url;
  if (typeof requestId !== 'string' || !requestId || typeof serverUrl !== 'string') return null;
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
  const rawName = typeof json.friendly_name === 'string' ? json.friendly_name.trim() : '';
  const rawDescription = typeof json.description === 'string' ? json.description.trim() : '';
  const existing = Array.isArray(json.existing_names) ? json.existing_names.filter((n): n is string => typeof n === 'string') : [];
  const already = typeof json.already_connected_as === 'string' && json.already_connected_as ? json.already_connected_as : null;
  return {
    requestId,
    serverUrl,
    friendlyName: rawName || url.hostname,
    description: rawDescription || null,
    existingNames: existing,
    alreadyConnectedAs: already,
  };
}

export type ConnectionTokenOutcome =
  | { kind: 'connected'; connectionId: string; toolCount: number; friendlyName: string; description: string | null }
  | { kind: 'failed'; message: string };

/** The `connection_secret_result` for the backend. It never includes the token. */
export function connectionSecretResult(requestId: string, outcome: ConnectionTokenOutcome | null, lastFailureMessage: string | null): Record<string, unknown> {
  const payload: Record<string, unknown> = { type: 'connection_secret_result', request_id: requestId };
  if (outcome?.kind === 'connected') {
    payload.status = 'connected';
    payload.connection_id = outcome.connectionId;
    payload.tool_count = outcome.toolCount;
    payload.friendly_name = outcome.friendlyName;
    if (outcome.description) payload.description = outcome.description;
  } else if (outcome?.kind === 'failed') {
    payload.status = 'failed';
    payload.message = outcome.message;
  } else if (lastFailureMessage) {
    payload.status = 'failed';
    payload.message = lastFailureMessage;
  } else {
    payload.status = 'canceled';
  }
  return payload;
}

/** Pasted tokens often carry the "Bearer " prefix from an example header; the stored value must not. */
export function cleanedToken(raw: string): string {
  let token = raw.trim();
  if (token.toLowerCase() === 'bearer') return '';
  if (token.toLowerCase().startsWith('bearer') && /\s/.test(token.charAt('bearer'.length))) {
    token = token.slice('bearer'.length).trim();
  }
  return token;
}

/** Replaces the token, and the longer leading fragments some services echo back, with a placeholder. */
export function scrubbed(message: string, token: string): string {
  if (!token) return message;
  let result = message.split(token).join('[token]');
  for (const length of [24, 16, 12, 8]) {
    if (token.length > length) result = result.split(token.slice(0, length)).join('[token]');
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Entry {
  request: ConnectionSecretRequest;
  send: SendText;
  isWorking: boolean;
  lastFailureMessage: string | null;
}

/** Port of `ConnectionTokenEntryCoordinator` + `ConnectionTokenConnector`. The form is Paprika's overlay; this never opens a window. */
export class ConnectionTokenEntryCoordinator {
  private entries = new Map<string, Entry>();

  constructor(private readonly api: BackendApiClient, private readonly secrets: HostSecretResponder) {}

  get pendingCount(): number {
    return this.entries.size;
  }

  remember(request: ConnectionSecretRequest, send: SendText): void {
    if (this.entries.has(request.requestId)) return;
    this.entries.set(request.requestId, { request, send, isWorking: false, lastFailureMessage: null });
  }

  dismiss(requestId: string): void {
    this.entries.delete(requestId);
  }

  submit(requestId: string, friendlyName: string, description: string | null, token: string, notify: (payload: Record<string, unknown>) => void): void {
    const entry = this.entries.get(requestId);
    if (!entry) {
      notify({ requestId, status: 'failed', message: 'This connection request is no longer waiting.' });
      return;
    }
    entry.isWorking = true;
    void this.connect(entry.request.serverUrl, friendlyName, description, token).then((outcome) => {
      const latest = this.entries.get(requestId);
      if (!latest) return;
      latest.isWorking = false;
      if (outcome.kind === 'connected') {
        this.finish(requestId, outcome);
        notify({ requestId, status: 'connected' });
      } else {
        latest.lastFailureMessage = outcome.message;
        notify({ requestId, status: 'failed', message: outcome.message });
      }
    });
  }

  cancel(requestId: string): void {
    this.finish(requestId, null);
  }

  private finish(requestId: string, outcome: ConnectionTokenOutcome | null): void {
    const entry = this.entries.get(requestId);
    if (!entry) return;
    this.entries.delete(requestId);
    entry.send(connectionSecretResult(requestId, outcome, entry.lastFailureMessage));
  }

  /** Register, save the token, and prove the service accepts it; a failed check removes the half-made connection and its token. */
  async connect(serverUrl: string, friendlyName: string, description: string | null, rawToken: string): Promise<ConnectionTokenOutcome> {
    const token = cleanedToken(rawToken);
    if (!token) return { kind: 'failed', message: 'Enter the token first.' };
    let connectionId: string;
    try {
      const connection = await this.api.postJson<{ id: string }>(
        '/settings/connections/manual_token',
        { server_url: serverUrl, friendly_name: friendlyName, ...(description ? { description } : {}) },
        120_000,
      );
      connectionId = connection.id;
    } catch (error) {
      return { kind: 'failed', message: `Could not add ${friendlyName}: ${scrubbed(errorMessage(error), token)}` };
    }
    try {
      await this.secrets.storeConnectionToken(connectionId, token, null);
    } catch (error) {
      await this.discard(connectionId);
      return { kind: 'failed', message: `Could not save the token to your Keychain: ${scrubbed(errorMessage(error), token)}` };
    }
    try {
      const verified = await this.api.getJson<{ id: string; tools?: unknown[] }>(`/settings/connections/${encodeURIComponent(connectionId)}/tools`, 120_000);
      return { kind: 'connected', connectionId: verified.id, toolCount: verified.tools?.length ?? 0, friendlyName, description };
    } catch (error) {
      await this.discard(connectionId);
      return { kind: 'failed', message: `${friendlyName} did not accept the token: ${scrubbed(errorMessage(error), token)}` };
    }
  }

  private async discard(connectionId: string): Promise<void> {
    await this.api.deleteJson(`/settings/connections/${encodeURIComponent(connectionId)}`).catch(() => {});
    await this.secrets.deleteConnectionToken(connectionId).catch(() => {});
  }
}
