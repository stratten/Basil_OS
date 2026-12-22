import fs from 'node:fs';
import path from 'node:path';
import { connectionPayload, declaredSecretNames, localServerSecretAccount, type McpConnection } from './connections/connectionModels';
import { ConnectionsModel, type ConnectionSecretStore } from './connections/connectionsModel';
import { LOCAL_SERVER_MESSAGE_TYPES, parseLocalServerIntent, validateLocalServerRegistration, type LocalServerIntent } from './connections/localServerIntents';
import { ProviderProfilesModel, providerProfileConfigurationPayload, providerProfileSummaryPayload, type ProviderProfileConfigurationRequest, type ProviderProfileSummary } from './connections/providerProfilesModel';
import { logMalformed, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilConnectionsSettingsBridge';
const SNAPSHOT_DEBOUNCE_MS = 150;
const GONE = 'That connection no longer exists.';
const PROFILE_GONE = 'That provider profile no longer exists.';
const GRANT_GONE = 'That workspace authorization no longer exists.';

const blank = (value: string) => !value.trim();

export function validateExternalUrl(url: string): string | null {
  try {
    return new URL(url).protocol === 'https:' ? null : 'Only https:// URLs can be opened.';
  } catch {
    return 'Only https:// URLs can be opened.';
  }
}

function validateStartFlowFields(serverUrl: string, friendlyName: string): string | null {
  if (blank(friendlyName)) return 'A name is required.';
  if (blank(serverUrl)) return 'A server URL is required.';
  return null;
}

/** `WorkspaceDirectoryCanonicalizer`: the resolved, symlink-followed folder, or why it cannot be a workspace. */
export function canonicalizeWorkspaceFolder(folder: string): { root: string } | { error: string } {
  if (!path.isAbsolute(folder)) return { error: 'The selected location is not a valid absolute path.' };
  let resolved: string;
  try {
    resolved = fs.realpathSync(path.normalize(folder));
  } catch {
    return { error: 'The selected folder no longer exists.' };
  }
  try {
    if (!fs.statSync(resolved).isDirectory()) return { error: 'The selected location is not a folder.' };
    fs.accessSync(resolved, fs.constants.R_OK | fs.constants.X_OK);
  } catch {
    return { error: 'The selected folder is not accessible.' };
  }
  return { root: resolved };
}

export interface ConnectionsPanelDeps extends SettingsPanelDeps {
  secrets: ConnectionSecretStore;
  openExternal: (url: string) => Promise<void>;
  newId: () => string;
  pickWorkspaceFolder: () => Promise<string | null>;
  /** Picks an image and returns it shrunk to an inline PNG data URL, or null when the person cancels. */
  pickConnectionIcon: (friendlyName: string) => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
}

/** Port of `SettingsShellWindowController+ConnectionsSettings` with its reconnect, icon, and local-server extensions. */
export class ConnectionsSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  readonly connections: ConnectionsModel;
  readonly profiles: ProviderProfilesModel;
  private windowId: string | null = null;
  private loadGeneration = 0;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: ConnectionsPanelDeps) {
    const changed = () => this.scheduleSnapshot();
    this.connections = new ConnectionsModel({ api: deps.api, secrets: deps.secrets, openExternal: deps.openExternal, changed, newId: deps.newId, sleep: deps.sleep });
    this.profiles = new ProviderProfilesModel(deps.api, changed);
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    const generation = ++this.loadGeneration;
    await Promise.all([this.connections.initialLoad(), this.profiles.loadProfiles()]);
    if (generation !== this.loadGeneration || this.windowId !== windowId) return;
    this.send({ ...(await this.stateEvent('init')), protocolVersion: 1 });
  }

  handleSettingsClosed(): void {
    this.windowId = null;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
  }

  handleConnectionCompleted(info: Record<string, string>): void {
    void this.connections.connectionCompleted(info);
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    const requestId = typeof body.requestId === 'string' ? body.requestId : null;
    const s = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : null);
    const description = s('description');
    const malformed = () => logMalformed('CONNECTIONS_SETTINGS', type);
    if (!requestId) return malformed();
    const model = this.connections;
    const withConnection = (run: (connection: McpConnection) => Promise<void>, messageOnSuccess = true) => {
      const connectionId = s('connectionId');
      if (connectionId === null) return malformed();
      const connection = model.find(connectionId);
      if (!connection) return this.result(requestId, 'error', GONE);
      return this.runConnectionAction(requestId, () => run(connection), messageOnSuccess);
    };

    switch (type) {
      case 'requestStartOAuth':
      case 'requestStartSlackOAuth':
      case 'requestStartGitHubDeviceFlow': {
        const serverUrl = s('serverUrl');
        const friendlyName = s('friendlyName');
        if (serverUrl === null || friendlyName === null) return malformed();
        const invalid = validateStartFlowFields(serverUrl, friendlyName);
        if (invalid) return this.result(requestId, 'error', invalid);
        const start = type === 'requestStartOAuth' ? model.startConnectionFlow.bind(model) : type === 'requestStartSlackOAuth' ? model.startSlackConnectionFlow.bind(model) : model.startGitHubDeviceFlow.bind(model);
        return this.runConnectionAction(requestId, () => start(serverUrl, friendlyName, description));
      }
      case 'requestCancelGitHubDeviceFlow':
        model.cancelGitHubDeviceFlow();
        await this.snapshotNow();
        return this.result(requestId, 'success', null);
      case 'requestCancelPendingOAuthFlow':
        model.cancelPendingOAuthFlow();
        await this.snapshotNow();
        return this.result(requestId, 'success', null);
      case 'requestOpenExternalUrl': {
        const url = s('url');
        if (url === null) return malformed();
        const invalid = validateExternalUrl(url);
        if (invalid) return this.result(requestId, 'error', invalid);
        await this.deps.openExternal(url);
        return this.result(requestId, 'success', null);
      }
      case 'requestRegisterManualToken': {
        const serverUrl = s('serverUrl');
        const friendlyName = s('friendlyName');
        const bearerToken = s('bearerToken');
        if (serverUrl === null || friendlyName === null || bearerToken === null) return malformed();
        const invalid = validateStartFlowFields(serverUrl, friendlyName) ?? (blank(bearerToken) ? 'A bearer token is required.' : null);
        if (invalid) return this.result(requestId, 'error', invalid);
        return this.runConnectionAction(requestId, () => model.registerManualTokenConnection(serverUrl, friendlyName, description, bearerToken));
      }
      case 'requestDeleteConnection':
        return withConnection((connection) => model.deleteConnection(connection), false);
      case 'requestRefreshTools':
        return withConnection((connection) => model.refreshTools(connection));
      case 'requestCheckConnectionStatus':
        return withConnection((connection) => model.checkConnectionStatus(connection));
      case 'requestReconnectConnection':
        return withConnection((connection) => model.reconnect(connection));
      case 'requestUpdateConnectionMetadata': {
        const friendlyName = s('friendlyName');
        if (s('connectionId') === null || friendlyName === null) return malformed();
        if (blank(friendlyName)) return this.result(requestId, 'error', 'A name is required.');
        return withConnection((connection) => model.updateConnectionMetadata(connection, friendlyName, description));
      }
      case 'requestReplaceConnectionToken': {
        const bearerToken = s('bearerToken');
        const connectionId = s('connectionId');
        if (connectionId === null || bearerToken === null) return malformed();
        if (blank(bearerToken)) return this.result(requestId, 'error', 'A bearer token is required.');
        const connection = model.find(connectionId);
        if (!connection) return this.result(requestId, 'error', GONE);
        if ((connection.authKind ?? 'manual_token') !== 'manual_token') return this.result(requestId, 'error', `${connection.friendlyName} signs in through its provider. Use Reconnect instead.`);
        return this.runConnectionAction(requestId, () => model.replaceManualToken(connection, bearerToken));
      }
      case 'requestUpdatePolicy': {
        const toolName = s('toolName');
        const policy = s('policy');
        if (s('connectionId') === null || toolName === null || policy === null) return malformed();
        return withConnection((connection) => model.updatePolicy(connection, toolName, policy), false);
      }
      case 'requestSetConnectionIcon': {
        const source = s('source');
        if (s('connectionId') === null || source === null) return malformed();
        if (blank(source)) return this.result(requestId, 'error', 'Enter the address of an image.');
        return withConnection((connection) => model.setConnectionIcon(connection, source));
      }
      case 'requestClearConnectionIcon':
        return withConnection((connection) => model.clearConnectionIcon(connection));
      case 'requestChooseConnectionIconFile': {
        const connectionId = s('connectionId');
        if (connectionId === null) return malformed();
        const connection = model.find(connectionId);
        if (!connection) return this.result(requestId, 'error', GONE);
        let source: string | null;
        try {
          source = await this.deps.pickConnectionIcon(connection.friendlyName);
        } catch (error) {
          return this.result(requestId, 'error', error instanceof Error ? error.message : String(error));
        }
        if (source === null) return this.result(requestId, 'canceled', null);
        return this.runConnectionAction(requestId, () => model.setConnectionIcon(connection, source));
      }
      case 'requestRefreshCallLog':
        await model.loadCallLog();
        await this.snapshotNow();
        return this.result(requestId, 'success', null);
      case 'requestSetGmailTransport': {
        const transport = s('transport');
        if (transport === null) return malformed();
        if (transport !== 'direct' && transport !== 'mcp') return this.result(requestId, 'error', 'Unknown Gmail connection mechanism.');
        return this.runConnectionAction(requestId, () => model.setGmailTransport(transport));
      }
      default:
        if (LOCAL_SERVER_MESSAGE_TYPES.has(type)) {
          const intent = parseLocalServerIntent(type, body);
          if (!intent) return malformed();
          return this.handleLocalServerIntent(intent);
        }
        return this.handleProviderProfileIntent(type, requestId, body, malformed);
    }
  }

  private async handleLocalServerIntent(intent: LocalServerIntent): Promise<void> {
    const model = this.connections;
    if (intent.kind === 'register') {
      const invalid = validateLocalServerRegistration(intent.registration, intent.secretValues);
      if (invalid) return this.result(intent.requestId, 'error', invalid);
      return this.runConnectionAction(intent.requestId, () => model.registerLocalServer(intent.registration, intent.secretValues));
    }
    const connection = model.find(intent.connectionId);
    if (!connection) return this.result(intent.requestId, 'error', GONE);
    const run: Record<Exclude<LocalServerIntent['kind'], 'register'>, () => Promise<void>> = {
      startCompanion: () => model.startLocalServerCompanion(connection),
      stopCompanion: () => model.stopLocalServerCompanion(connection),
      setStartWithBasil: () => model.setLocalServerCompanionStartWithBasil(connection, intent.kind === 'setStartWithBasil' && intent.enabled),
      saveSecrets: () => model.saveLocalServerSecrets(connection, intent.kind === 'saveSecrets' ? intent.secretValues : {}),
      refreshStatus: () => model.refreshLocalServerStatus(connection),
      prepare: () => model.prepareLocalServer(connection),
      cancelPrepare: () => model.cancelPrepareLocalServer(connection),
      installRequirement: () => (intent.kind === 'installRequirement' ? model.installLocalServerRequirement(connection, intent.name, intent.command) : Promise.resolve()),
    };
    return this.runConnectionAction(intent.requestId, run[intent.kind]);
  }

  private async handleProviderProfileIntent(type: string, requestId: string, body: JsonRecord, malformed: () => void): Promise<void> {
    const model = this.profiles;
    const s = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : null);
    const list = (key: string) => (Array.isArray(body[key]) && (body[key] as unknown[]).every((item) => typeof item === 'string') ? (body[key] as string[]) : null);
    const revision = typeof body.expectedRevision === 'number' ? Math.trunc(body.expectedRevision) : null;
    const profileId = s('profileId');
    const findProfile = (checkRevision: boolean): ProviderProfileSummary | null => {
      const profile = model.profiles.find((entry) => entry.id === profileId) ?? null;
      if (!profile) {
        this.result(requestId, 'error', PROFILE_GONE);
        return null;
      }
      if (checkRevision && profile.revision !== revision) {
        this.result(requestId, 'error', 'This provider profile was changed elsewhere. Reload and try again.');
        return null;
      }
      return profile;
    };
    const configuration = (): ProviderProfileConfigurationRequest | null => {
      const displayName = s('displayName');
      const launchArgv = list('launchArgv');
      const environmentAllowlist = list('environmentAllowlist');
      const routingHints = list('routingHints');
      if (displayName === null || !launchArgv || !environmentAllowlist || !routingHints) return null;
      return { displayName, launchArgv, environmentAllowlist, authenticationMethodId: s('authenticationMethodId'), description: s('description'), routingHints };
    };
    const profileValidation = (config: ProviderProfileConfigurationRequest) => (blank(config.displayName) ? 'A display name is required.' : config.launchArgv.length === 0 || blank(config.launchArgv[0]!) ? 'An absolute executable path is required.' : null);
    const mutate = async (operation: () => Promise<boolean>, messageOnSuccess = true) => {
      const didSave = await operation();
      await this.snapshotNow();
      this.result(requestId, didSave ? 'success' : 'error', didSave ? (messageOnSuccess ? model.statusMessage : null) : model.errorMessage);
    };

    switch (type) {
      case 'requestCreateProviderProfile': {
        const config = configuration();
        if (!config) return malformed();
        const invalid = profileValidation(config);
        if (invalid) return this.result(requestId, 'error', invalid);
        return mutate(() => model.createProfile(config));
      }
      case 'requestUpdateProviderProfile': {
        const config = configuration();
        if (profileId === null || revision === null || !config) return malformed();
        const invalid = profileValidation(config);
        if (invalid) return this.result(requestId, 'error', invalid);
        const profile = findProfile(true);
        return profile ? mutate(() => model.updateProfile(profile, config)) : undefined;
      }
      case 'requestSetProviderProfileEnabled': {
        if (profileId === null || revision === null || typeof body.enabled !== 'boolean') return malformed();
        const enabled = body.enabled;
        const profile = findProfile(true);
        return profile ? mutate(() => model.setProfileEnabled(profile, enabled)) : undefined;
      }
      case 'requestRemoveProviderProfile': {
        if (profileId === null || revision === null) return malformed();
        const profile = findProfile(true);
        return profile ? mutate(() => model.removeProfile(profile), false) : undefined;
      }
      case 'requestLoadProviderProfileConfiguration': {
        if (profileId === null) return malformed();
        const profile = findProfile(false);
        if (!profile) return;
        const loaded = await model.loadProfileConfiguration(profile);
        const event: JsonRecord = { type: 'providerProfileConfiguration', requestId, configuration: loaded ? providerProfileConfigurationPayload(loaded) : null };
        if (!loaded && model.errorMessage) event.errorMessage = model.errorMessage;
        this.send(event);
        return this.result(requestId, loaded ? 'success' : 'error', loaded ? null : model.errorMessage);
      }
      case 'requestChooseWorkspaceFolder': {
        if (profileId === null) return malformed();
        const chosen = await this.deps.pickWorkspaceFolder();
        if (chosen === null) {
          this.send({ type: 'workspaceFolderChosen', requestId, profileId, canonicalWorkspaceRoot: null });
          return this.result(requestId, 'canceled', null);
        }
        const outcome = canonicalizeWorkspaceFolder(chosen);
        if ('root' in outcome) {
          this.send({ type: 'workspaceFolderChosen', requestId, profileId, canonicalWorkspaceRoot: outcome.root });
          return this.result(requestId, 'success', null);
        }
        model.errorMessage = outcome.error;
        await this.snapshotNow();
        this.send({ type: 'workspaceFolderChosen', requestId, profileId, canonicalWorkspaceRoot: null, errorMessage: outcome.error });
        return this.result(requestId, 'error', outcome.error);
      }
      case 'requestCreateWorkspaceGrant':
      case 'requestUpdateWorkspaceGrant':
      case 'requestRevokeWorkspaceGrant': {
        const label = s('workspaceLabel');
        const routingHints = list('routingHints');
        const grantId = s('grantId');
        const root = s('canonicalWorkspaceRoot');
        if (profileId === null) return malformed();
        if (type === 'requestCreateWorkspaceGrant' && (root === null || label === null || !routingHints)) return malformed();
        if (type === 'requestUpdateWorkspaceGrant' && (grantId === null || revision === null || label === null || !routingHints)) return malformed();
        if (type === 'requestRevokeWorkspaceGrant' && (grantId === null || revision === null)) return malformed();
        if (type !== 'requestRevokeWorkspaceGrant' && blank(label!)) return this.result(requestId, 'error', 'A workspace label is required.');
        const profile = findProfile(false);
        if (!profile) return;
        if (type === 'requestCreateWorkspaceGrant') return mutate(() => model.createWorkspaceGrant(profile, root!, label!, s('description'), routingHints!));
        const grant = profile.activeWorkspaceGrants.find((entry) => entry.id === grantId);
        if (!grant) return this.result(requestId, 'error', GRANT_GONE);
        if (grant.revision !== revision) return this.result(requestId, 'error', 'This workspace authorization was changed elsewhere. Reload and try again.');
        if (type === 'requestUpdateWorkspaceGrant') return mutate(() => model.updateWorkspaceGrant(profile, grant, label!, s('description'), routingHints!));
        return mutate(() => model.revokeWorkspaceGrant(profile, grant), false);
      }
      default:
        malformed();
    }
  }

  /** Runs one action, then sends the combined snapshot and the action's result, reporting the model's status or error message as the Swift controller does. */
  private async runConnectionAction(requestId: string, action: () => Promise<void>, messageOnSuccess = true): Promise<void> {
    await action();
    const model = this.connections;
    const succeeded = model.errorMessage === null;
    await this.snapshotNow();
    this.result(requestId, succeeded ? 'success' : 'error', succeeded ? (messageOnSuccess ? model.statusMessage : null) : model.errorMessage);
  }

  private async stateEvent(type: 'init' | 'snapshot'): Promise<JsonRecord> {
    const c = this.connections;
    const p = this.profiles;
    const accounts = c.connections.flatMap((connection) => {
      const details = connection.localServer;
      if (!details) return [];
      return declaredSecretNames(details).map((name) => localServerSecretAccount(connection.id, name));
    });
    const saved = new Set<string>();
    for (const account of accounts) if (await this.deps.secrets.has(account).catch(() => false)) saved.add(account);
    return {
      type,
      starterServers: c.starterServers,
      connections: c.connections.map((connection) => connectionPayload(connection, (account) => saved.has(account))),
      callLogEntries: c.callLogEntries,
      isLoading: c.isLoading,
      isAddingConnection: c.isAddingConnection,
      isLoadingCallLog: c.isLoadingCallLog,
      gmailTransport: c.gmailTransport,
      gmailTransportPinnedByEnvironment: c.gmailTransportPinnedByEnvironment,
      errorMessage: c.errorMessage,
      statusMessage: c.statusMessage,
      pendingFlowFriendlyName: c.pendingFlowFriendlyName,
      githubDeviceFlow: c.githubDeviceFlow,
      isPollingGitHubDeviceFlow: c.isPollingGitHubDeviceFlow,
      providerProfiles: p.profiles.map(providerProfileSummaryPayload),
      isLoadingProviderProfiles: p.isLoading,
      isMutatingProviderProfiles: p.isMutating,
      providerProfilesStatusMessage: p.statusMessage,
      providerProfilesErrorMessage: p.errorMessage,
    };
  }

  private scheduleSnapshot(): void {
    if (!this.windowId) return;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      void this.snapshotNow();
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  private async snapshotNow(): Promise<void> {
    if (!this.windowId) return;
    this.send(await this.stateEvent('snapshot'));
  }

  private result(requestId: string, status: 'success' | 'error' | 'canceled', message: string | null): void {
    const event: JsonRecord = { type: 'intentResult', requestId, status };
    if (message !== null) event.message = message;
    this.send(event);
  }

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }
}
