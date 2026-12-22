import type { BackendApiClient } from '../../backend/backendApiClient';
import type { JsonRecord } from '../settingsPanelKit';
import {
  companionFailure,
  declaredSecretNames,
  localServerSecretAccount,
  parseAuthorizationUrl,
  parseCallLog,
  parseConnection,
  parseConnections,
  parseConnectionStatus,
  parseDeviceFlowPoll,
  parseDeviceFlowStart,
  parseGmailTransport,
  parseStarterServers,
  type GitHubDeviceFlow,
  type McpConnection,
  type StarterServer,
} from './connectionModels';
import { registrationBody, type LocalServerRegistration } from './localServerIntents';
import { reason } from './providerProfilesModel';

/** The vault entries a connection's token and its local server's secrets live in, addressed by Keychain account. */
export interface ConnectionSecretStore {
  store(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
  has(account: string): Promise<boolean>;
}

export interface ConnectionsModelDeps {
  api: BackendApiClient;
  secrets: ConnectionSecretStore;
  openExternal: (url: string) => Promise<void>;
  changed: () => void;
  newId: () => string;
  sleep?: (ms: number) => Promise<void>;
}

const SIGN_IN_TIMEOUT_MS = 120_000;
const ICON_TIMEOUT_MS = 30_000;
const LOCAL_SERVER_LONG_TIMEOUT_MS = 240_000;
const LOCAL_SERVER_TIMEOUT_MS = 60_000;

/** Port of `ConnectionsSettingsViewModel` with its local-server and icon extensions. */
export class ConnectionsModel {
  connections: McpConnection[] = [];
  starterServers: StarterServer[] = [];
  callLogEntries: JsonRecord[] = [];
  gmailTransport = 'direct';
  gmailTransportPinnedByEnvironment = false;
  isLoading = false;
  isAddingConnection = false;
  isLoadingCallLog = false;
  errorMessage: string | null = null;
  statusMessage: string | null = null;
  pendingFlowFriendlyName: string | null = null;
  githubDeviceFlow: GitHubDeviceFlow | null = null;
  isPollingGitHubDeviceFlow = false;
  private pendingReconnectConnectionId: string | null = null;
  private deviceFlowGeneration = 0;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: ConnectionsModelDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private get api(): BackendApiClient {
    return this.deps.api;
  }

  private set(change: () => void): void {
    change();
    this.deps.changed();
  }

  private clearMessages(): void {
    this.set(() => {
      this.errorMessage = null;
      this.statusMessage = null;
    });
  }

  find(connectionId: string): McpConnection | null {
    return this.connections.find((connection) => connection.id === connectionId) ?? null;
  }

  async initialLoad(): Promise<void> {
    await Promise.all([this.loadStarterServers(), this.loadConnections(), this.loadCallLog(), this.loadGmailTransport()]);
  }

  /** A browser sign-in came back through `basil://mcp/...`: report it, reload, and list the new connection's tools. */
  async connectionCompleted(info: Record<string, string>): Promise<void> {
    const wasReconnect = this.pendingReconnectConnectionId !== null;
    this.set(() => {
      this.pendingFlowFriendlyName = null;
      this.pendingReconnectConnectionId = null;
      if (info.status && info.status !== 'ok' && info.message !== undefined) this.errorMessage = wasReconnect ? `Reconnect failed: ${info.message}` : `Connection failed: ${info.message}`;
      else this.statusMessage = wasReconnect ? 'Reconnected. Fetching tools...' : 'Connection added. Fetching tools...';
    });
    await this.loadConnections();
    const connection = info.connection_id ? this.find(info.connection_id) : null;
    if (connection) await this.refreshTools(connection);
  }

  async loadGmailTransport(): Promise<void> {
    try {
      const state = parseGmailTransport(await this.api.getJson<unknown>('/settings/connections/gmail_transport'));
      this.set(() => {
        this.gmailTransport = state.effective;
        this.gmailTransportPinnedByEnvironment = state.pinnedByEnvironment;
      });
    } catch {
      // The tab keeps its default mechanism until the backend answers.
    }
  }

  async setGmailTransport(transport: string): Promise<void> {
    this.clearMessages();
    if (transport !== 'direct' && transport !== 'mcp') {
      this.set(() => (this.errorMessage = 'Unknown Gmail connection mechanism.'));
      return;
    }
    try {
      const state = parseGmailTransport(await this.api.putJson<unknown>('/settings/connections/gmail_transport', { transport }));
      this.set(() => {
        this.gmailTransport = state.effective;
        this.gmailTransportPinnedByEnvironment = state.pinnedByEnvironment;
      });
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not change the Gmail connection mechanism: ${reason(error)}`));
      return;
    }
    if (this.gmailTransportPinnedByEnvironment) {
      this.set(() => (this.statusMessage = 'Saved, but the BASIL_GMAIL_TRANSPORT environment variable is set, so it still decides which mechanism Gmail uses.'));
      return;
    }
    for (const connection of this.connections.filter((entry) => entry.serverUrl.includes('gmailmcp.googleapis.com'))) {
      await this.refreshTools(connection);
      if (this.errorMessage !== null) return;
    }
    this.set(() => (this.statusMessage = transport === 'mcp' ? "Gmail now uses Google's hosted Gmail MCP server." : 'Gmail now uses the Gmail API directly.'));
  }

  async loadStarterServers(): Promise<void> {
    try {
      const servers = parseStarterServers(await this.api.getJson<unknown>('/settings/connections/starter_servers'));
      this.set(() => (this.starterServers = servers));
    } catch {
      // Starter servers are suggestions; the tab works without them.
    }
  }

  async loadConnections(): Promise<void> {
    this.set(() => (this.isLoading = true));
    try {
      const connections = parseConnections(await this.api.getJson<unknown>('/settings/connections'));
      this.connections = connections;
    } catch (error) {
      this.errorMessage = `Failed to load connections: ${reason(error)}`;
    } finally {
      this.set(() => (this.isLoading = false));
    }
  }

  async loadCallLog(): Promise<void> {
    this.set(() => (this.isLoadingCallLog = true));
    try {
      this.callLogEntries = parseCallLog(await this.api.getJson<unknown>('/settings/connections/call_log?limit=50'));
    } catch {
      // The call log keeps its last entries.
    } finally {
      this.set(() => (this.isLoadingCallLog = false));
    }
  }

  private async beginAdding(): Promise<void> {
    this.set(() => {
      this.isAddingConnection = true;
      this.errorMessage = null;
      this.statusMessage = null;
    });
  }

  private endAdding(): void {
    this.set(() => (this.isAddingConnection = false));
  }

  /** Opens the provider's sign-in in the browser; the result comes back as `basil://mcp/connection_complete`. */
  async startConnectionFlow(serverUrl: string, friendlyName: string, description: string | null, reconnectConnectionId: string | null = null): Promise<void> {
    await this.beginAdding();
    try {
      const body = this.flowBody(serverUrl, friendlyName, description, reconnectConnectionId);
      const url = parseAuthorizationUrl(await this.api.postJson<unknown>('/settings/connections/start_oauth', body, SIGN_IN_TIMEOUT_MS));
      this.set(() => {
        this.pendingFlowFriendlyName = friendlyName;
        this.pendingReconnectConnectionId = reconnectConnectionId;
      });
      await this.deps.openExternal(url);
      this.set(() => (this.statusMessage = reconnectConnectionId === null ? `Complete sign-in in your browser to finish adding ${friendlyName}.` : `Complete sign-in in your browser to reconnect ${friendlyName}.`));
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not start ${friendlyName} sign-in: ${reason(error)}`));
    } finally {
      this.endAdding();
    }
  }

  async startSlackConnectionFlow(serverUrl: string, friendlyName: string, description: string | null, reconnectConnectionId: string | null = null): Promise<void> {
    await this.beginAdding();
    try {
      const body = this.flowBody(serverUrl, friendlyName, description, reconnectConnectionId);
      const url = parseAuthorizationUrl(await this.api.postJson<unknown>('/settings/connections/slack/start_oauth', body, SIGN_IN_TIMEOUT_MS));
      try {
        new URL(url);
      } catch {
        this.set(() => (this.errorMessage = 'Slack returned an invalid authorization URL.'));
        return;
      }
      this.set(() => {
        this.pendingFlowFriendlyName = friendlyName;
        this.pendingReconnectConnectionId = reconnectConnectionId;
      });
      await this.deps.openExternal(url);
      this.set(() => (this.statusMessage = reconnectConnectionId === null ? `Complete Slack sign-in in your browser to finish adding ${friendlyName}.` : `Complete Slack sign-in in your browser to reconnect ${friendlyName}.`));
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not start ${friendlyName} sign-in: ${reason(error)}`));
    } finally {
      this.endAdding();
    }
  }

  /** GitHub's hosted server takes OAuth App device-flow tokens; this resolves once the person approves, the code fails, or the flow is canceled. */
  async startGitHubDeviceFlow(serverUrl: string, friendlyName: string, description: string | null, reconnectConnectionId: string | null = null): Promise<void> {
    await this.beginAdding();
    this.set(() => (this.isPollingGitHubDeviceFlow = false));
    const generation = ++this.deviceFlowGeneration;
    try {
      const flow = parseDeviceFlowStart(await this.api.postJson<unknown>('/settings/connections/github/start_device_flow', this.flowBody(serverUrl, friendlyName, description, reconnectConnectionId), SIGN_IN_TIMEOUT_MS));
      this.set(() => {
        this.githubDeviceFlow = flow;
        this.statusMessage = `Enter code ${flow.userCode} on GitHub to authorize Basil.`;
      });
      await this.deps.openExternal(flow.verificationUri).catch(() => {});
      this.set(() => (this.isPollingGitHubDeviceFlow = true));
      await this.pollGitHubDeviceFlow(flow.deviceCode, flow.interval, reconnectConnectionId !== null, generation);
    } catch (error) {
      if (generation === this.deviceFlowGeneration) {
        this.set(() => {
          this.githubDeviceFlow = null;
          this.errorMessage = `Could not start GitHub sign-in: ${reason(error)}`;
        });
      }
    } finally {
      if (generation === this.deviceFlowGeneration) {
        this.set(() => {
          this.isAddingConnection = false;
          this.isPollingGitHubDeviceFlow = false;
        });
      }
    }
  }

  private async pollGitHubDeviceFlow(deviceCode: string, initialInterval: number, isReconnect: boolean, generation: number): Promise<void> {
    let interval = Math.max(initialInterval, 5);
    const current = () => generation === this.deviceFlowGeneration;
    while (current()) {
      await this.sleep(interval * 1000);
      if (!current()) return;
      let response;
      try {
        response = parseDeviceFlowPoll(await this.api.postJson<unknown>('/settings/connections/github/poll_device_flow', { device_code: deviceCode }, SIGN_IN_TIMEOUT_MS));
      } catch (error) {
        if (!current()) return;
        this.set(() => {
          this.githubDeviceFlow = null;
          this.errorMessage = `GitHub authorization failed: ${reason(error)}`;
        });
        return;
      }
      if (!current()) return;
      if (response.status === 'pending') {
        interval = Math.max(response.interval ?? interval, 5);
        this.set(() => (this.statusMessage = 'Waiting for GitHub authorization...'));
        continue;
      }
      if (response.status === 'ok' && response.connection) {
        const connection = response.connection;
        this.set(() => {
          this.githubDeviceFlow = null;
          this.statusMessage = isReconnect ? 'GitHub reconnected. Fetching tools...' : 'GitHub connected. Fetching tools...';
          this.replaceConnection(connection);
        });
        await this.refreshTools(connection);
        return;
      }
      this.set(() => {
        this.githubDeviceFlow = null;
        this.errorMessage = response.message ?? `GitHub authorization returned an unexpected status: ${response.status}`;
      });
      return;
    }
  }

  cancelGitHubDeviceFlow(): void {
    this.deviceFlowGeneration += 1;
    this.set(() => {
      this.githubDeviceFlow = null;
      this.isPollingGitHubDeviceFlow = false;
      this.isAddingConnection = false;
      this.statusMessage = null;
    });
  }

  cancelPendingOAuthFlow(): void {
    this.set(() => {
      this.pendingFlowFriendlyName = null;
      this.pendingReconnectConnectionId = null;
      this.isAddingConnection = false;
      this.errorMessage = null;
      this.statusMessage = null;
    });
  }

  /** The bearer token goes to the vault, never to the backend, which asks for it by connection id. */
  async registerManualTokenConnection(serverUrl: string, friendlyName: string, description: string | null, bearerToken: string): Promise<void> {
    await this.beginAdding();
    try {
      const body: JsonRecord = { server_url: serverUrl, friendly_name: friendlyName };
      if (description !== null) body.description = description;
      const connection = parseConnection(await this.api.postJson<unknown>('/settings/connections/manual_token', body, SIGN_IN_TIMEOUT_MS));
      await this.deps.secrets.store(connection.id, bearerToken);
      this.set(() => {
        this.statusMessage = `Added ${connection.friendlyName}. Fetching tools...`;
        this.replaceConnection(connection);
      });
      await this.refreshTools(connection);
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not add ${friendlyName}: ${reason(error)}`));
    } finally {
      this.endAdding();
    }
  }

  /** Re-runs the sign-in that created the connection; it keeps its id, so policies, description and history survive. */
  async reconnect(connection: McpConnection): Promise<void> {
    if (connection.authKind === 'oauth') return this.startConnectionFlow(connection.serverUrl, connection.friendlyName, null, connection.id);
    if (connection.authKind === 'slack') return this.startSlackConnectionFlow(connection.serverUrl, connection.friendlyName, null, connection.id);
    if (connection.authKind === 'github_device') return this.startGitHubDeviceFlow(connection.serverUrl, connection.friendlyName, null, connection.id);
    this.set(() => {
      this.statusMessage = null;
      this.errorMessage = `${connection.friendlyName} uses a pasted token. Replace the token to reconnect.`;
    });
  }

  async replaceManualToken(connection: McpConnection, bearerToken: string): Promise<void> {
    this.clearMessages();
    try {
      await this.deps.secrets.store(connection.id, bearerToken);
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not save the token for ${connection.friendlyName}: ${reason(error)}`));
      return;
    }
    await this.refreshTools(connection);
  }

  async deleteConnection(connection: McpConnection): Promise<void> {
    this.clearMessages();
    try {
      await this.api.deleteJson(`/settings/connections/${encodeURIComponent(connection.id)}`);
      this.set(() => (this.statusMessage = `Removed ${connection.friendlyName}.`));
      await this.loadConnections();
    } catch (error) {
      this.set(() => (this.errorMessage = `Failed to remove ${connection.friendlyName}: ${reason(error)}`));
    }
  }

  async refreshTools(connection: McpConnection): Promise<void> {
    this.set(() => (this.errorMessage = null));
    await this.connectionCall(() => this.api.getJson<unknown>(`/settings/connections/${encodeURIComponent(connection.id)}/tools`), (updated) => `Refreshed tool catalog: ${updated.tools.length} tools for ${updated.friendlyName}.`, `Could not refresh ${connection.friendlyName} tools`);
  }

  async updateConnectionMetadata(connection: McpConnection, friendlyName: string, description: string | null): Promise<void> {
    this.set(() => (this.errorMessage = null));
    const body: JsonRecord = { friendly_name: friendlyName };
    if (description !== null) body.description = description;
    await this.connectionCall(() => this.api.putJson<unknown>(`/settings/connections/${encodeURIComponent(connection.id)}/metadata`, body), (updated) => `Updated ${updated.friendlyName}.`, `Could not update ${connection.friendlyName}`);
  }

  async checkConnectionStatus(connection: McpConnection): Promise<void> {
    this.set(() => (this.errorMessage = null));
    try {
      const response = parseConnectionStatus(await this.api.postJson<unknown>(`/settings/connections/${encodeURIComponent(connection.id)}/status`, {}));
      this.set(() => {
        this.replaceConnection(response.connection);
        this.statusMessage = response.refreshedCredentials ? `${response.connection.friendlyName}: ${response.message} Credentials were refreshed.` : `${response.connection.friendlyName}: ${response.message}`;
      });
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not check ${connection.friendlyName}: ${reason(error)}`));
    }
  }

  async updatePolicy(connection: McpConnection, toolName: string, policy: string): Promise<void> {
    this.set(() => (this.errorMessage = null));
    await this.connectionCall(() => this.api.putJson<unknown>(`/settings/connections/${encodeURIComponent(connection.id)}/policy`, { policies: [{ tool_name: toolName, policy }] }), null, `Could not update ${toolName} policy`);
  }

  async setConnectionIcon(connection: McpConnection, source: string): Promise<void> {
    this.clearMessages();
    await this.connectionCall(() => this.api.postJson<unknown>(`/settings/connections/${encodeURIComponent(connection.id)}/icon`, { source }, ICON_TIMEOUT_MS), (updated) => `Updated the icon for ${updated.friendlyName}.`, `Could not set the icon for ${connection.friendlyName}`);
  }

  async clearConnectionIcon(connection: McpConnection): Promise<void> {
    this.clearMessages();
    await this.connectionCall(() => this.api.postJson<unknown>(`/settings/connections/${encodeURIComponent(connection.id)}/icon/clear`, {}, ICON_TIMEOUT_MS), (updated) => `Removed the icon for ${updated.friendlyName}.`, `Could not remove the icon for ${connection.friendlyName}`);
  }

  /** Saves each declared secret under the new connection's id, then adds the program; the values never travel to the backend. */
  async registerLocalServer(registration: LocalServerRegistration, secretValues: Record<string, string>): Promise<void> {
    await this.beginAdding();
    const connectionId = this.deps.newId();
    const storedAccounts: string[] = [];
    try {
      for (const name of declaredSecretNames(registration)) {
        const value = secretValues[name];
        if (!value) throw new Error(`A value for ${name} is required.`);
        const account = localServerSecretAccount(connectionId, name);
        await this.deps.secrets.store(account, value);
        storedAccounts.push(account);
      }
      const connection = parseConnection(await this.api.postJson<unknown>('/settings/connections/local_server', registrationBody(registration, connectionId), LOCAL_SERVER_LONG_TIMEOUT_MS));
      this.set(() => {
        this.replaceConnection(connection);
        const install = connection.localServer?.install;
        this.statusMessage = install && install.ready === false ? `Added ${connection.friendlyName}. It needs setup first: review what it will install and download, then choose Prepare.` : `Added ${connection.friendlyName} with ${connection.tools.length} tools.`;
      });
    } catch (error) {
      for (const account of storedAccounts) await this.deps.secrets.delete(account).catch(() => {});
      this.set(() => (this.errorMessage = `Could not add ${registration.friendlyName}: ${reason(error)}`));
    } finally {
      this.endAdding();
    }
  }

  async saveLocalServerSecrets(connection: McpConnection, secretValues: Record<string, string>): Promise<void> {
    this.clearMessages();
    const details = connection.localServer;
    if (!details) {
      this.set(() => (this.errorMessage = `${connection.friendlyName} is not a program on this Mac.`));
      return;
    }
    const supplied = declaredSecretNames(details).filter((name) => Boolean(secretValues[name]));
    if (supplied.length === 0) {
      this.set(() => (this.errorMessage = 'Enter a value for at least one secret.'));
      return;
    }
    try {
      for (const name of supplied) await this.deps.secrets.store(localServerSecretAccount(connection.id, name), secretValues[name] ?? '');
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not save the secret values for ${connection.friendlyName}: ${reason(error)}`));
      return;
    }
    if (details.companion) {
      try {
        const updated = parseConnection(await this.api.postJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/companion/start`, {}, LOCAL_SERVER_LONG_TIMEOUT_MS));
        this.set(() => this.replaceConnection(updated));
        const failure = companionFailure(updated);
        if (failure) {
          this.set(() => (this.errorMessage = `Saved the values, but the background program did not start. ${failure}`));
          return;
        }
      } catch (error) {
        this.set(() => (this.errorMessage = `Saved the values, but the background program for ${connection.friendlyName} could not be started: ${reason(error)}`));
        return;
      }
    }
    await this.refreshTools(connection);
  }

  async startLocalServerCompanion(connection: McpConnection): Promise<void> {
    this.clearMessages();
    try {
      const updated = parseConnection(await this.api.postJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/companion/start`, {}, LOCAL_SERVER_LONG_TIMEOUT_MS));
      const failure = companionFailure(updated);
      this.set(() => {
        this.replaceConnection(updated);
        if (failure) this.errorMessage = failure;
        else this.statusMessage = `Started the background program for ${updated.friendlyName}.`;
      });
    } catch (error) {
      this.set(() => (this.errorMessage = `Could not start the background program for ${connection.friendlyName}: ${reason(error)}`));
    }
  }

  async stopLocalServerCompanion(connection: McpConnection): Promise<void> {
    this.clearMessages();
    await this.connectionCall(() => this.api.postJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/companion/stop`, {}, LOCAL_SERVER_TIMEOUT_MS), (updated) => `Stopped the background program for ${updated.friendlyName}.`, `Could not stop the background program for ${connection.friendlyName}`);
  }

  async setLocalServerCompanionStartWithBasil(connection: McpConnection, enabled: boolean): Promise<void> {
    this.clearMessages();
    await this.connectionCall(
      () => this.api.putJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/companion`, { start_with_basil: enabled }),
      (updated) => (enabled ? `The background program for ${updated.friendlyName} will start whenever Basil starts.` : `The background program for ${updated.friendlyName} will start the first time it is used.`),
      `Could not change the setting for ${connection.friendlyName}`,
    );
  }

  /** Silent: the page asks every few seconds while something changes, so it neither shows nor clears a message. */
  async refreshLocalServerStatus(connection: McpConnection): Promise<void> {
    try {
      const updated = parseConnection(await this.api.getJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/status`));
      this.set(() => this.replaceConnection(updated));
    } catch {
      // A failed status read leaves the last known state.
    }
  }

  async prepareLocalServer(connection: McpConnection): Promise<void> {
    this.clearMessages();
    await this.connectionCall(() => this.api.postJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/prepare`, {}, LOCAL_SERVER_TIMEOUT_MS), (updated) => `Preparing ${updated.friendlyName}.`, `Could not prepare ${connection.friendlyName}`);
  }

  async cancelPrepareLocalServer(connection: McpConnection): Promise<void> {
    this.clearMessages();
    await this.connectionCall(() => this.api.postJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/prepare/cancel`, {}, LOCAL_SERVER_TIMEOUT_MS), (updated) => `Stopped preparing ${updated.friendlyName}.`, `Could not stop preparing ${connection.friendlyName}`);
  }

  /** Choosing the button is the approval; `command` is the exact text it showed, and the backend refuses any other. */
  async installLocalServerRequirement(connection: McpConnection, name: string, command: string): Promise<void> {
    this.clearMessages();
    await this.connectionCall(() => this.api.postJson<unknown>(`/settings/connections/local_server/${encodeURIComponent(connection.id)}/requirements/install`, { name, command }, LOCAL_SERVER_TIMEOUT_MS), (updated) => `Installing ${name} for ${updated.friendlyName}.`, `Could not install ${name}`);
  }

  replaceConnection(updated: McpConnection): void {
    const index = this.connections.findIndex((connection) => connection.id === updated.id);
    if (index >= 0) this.connections[index] = updated;
    else this.connections.push(updated);
  }

  private flowBody(serverUrl: string, friendlyName: string, description: string | null, connectionId: string | null): JsonRecord {
    const body: JsonRecord = { server_url: serverUrl, friendly_name: friendlyName };
    if (description !== null) body.description = description;
    if (connectionId !== null) body.connection_id = connectionId;
    return body;
  }

  private async connectionCall(request: () => Promise<unknown>, success: ((updated: McpConnection) => string) | null, failurePrefix: string): Promise<void> {
    try {
      const updated = parseConnection(await request());
      this.set(() => {
        this.replaceConnection(updated);
        if (success) this.statusMessage = success(updated);
      });
    } catch (error) {
      this.set(() => (this.errorMessage = `${failurePrefix}: ${reason(error)}`));
    }
  }
}
