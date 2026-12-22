import type { JsonRecord } from '../settingsPanelKit';

/** Port of the `APIClient` connection shapes. A list decodes all-or-nothing, as `JSONDecoder` does, so a malformed record surfaces as a load failure instead of a silently shortened list. */
export class ConnectionDecodingError extends Error {
  constructor(what: string) {
    super(`The data couldn't be read because it is missing or malformed (${what}).`);
  }
}

function rec(value: unknown, what: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConnectionDecodingError(what);
  return value as JsonRecord;
}

function reqStr(raw: JsonRecord, key: string): string {
  if (typeof raw[key] !== 'string') throw new ConnectionDecodingError(key);
  return raw[key] as string;
}

function optStr(raw: JsonRecord, key: string): string | null {
  const value = raw[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ConnectionDecodingError(key);
  return value;
}

function reqBool(raw: JsonRecord, key: string): boolean {
  if (typeof raw[key] !== 'boolean') throw new ConnectionDecodingError(key);
  return raw[key] as boolean;
}

function optBool(raw: JsonRecord, key: string): boolean | null {
  const value = raw[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') throw new ConnectionDecodingError(key);
  return value;
}

function reqInt(raw: JsonRecord, key: string): number {
  if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) throw new ConnectionDecodingError(key);
  return raw[key] as number;
}

function optInt(raw: JsonRecord, key: string): number | null {
  const value = raw[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ConnectionDecodingError(key);
  return value;
}

function strList(raw: JsonRecord, key: string): string[] {
  const value = raw[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new ConnectionDecodingError(key);
  return value as string[];
}

function list<T>(value: unknown, what: string, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new ConnectionDecodingError(what);
  return value.map(parse);
}

export interface StarterServer {
  id: string;
  friendlyName: string;
  serverUrl: string;
  description: string;
}

export function parseStarterServers(response: unknown): StarterServer[] {
  return list(rec(response, 'starter servers').starter_servers, 'starter_servers', (item) => {
    const raw = rec(item, 'starter server');
    return { id: reqStr(raw, 'id'), friendlyName: reqStr(raw, 'friendly_name'), serverUrl: reqStr(raw, 'server_url'), description: reqStr(raw, 'description') };
  });
}

export interface CompanionStatus {
  commandSummary: string;
  startWithBasil: boolean;
  fixedPort: number | null;
  secretEnv: string[];
  status: string;
  port: number | null;
  lastError: string | null;
  logTail: string;
  restartCount: number;
  hasProbe: boolean | null;
  healthPhase: string | null;
  healthMessage: string | null;
  actionKind: string | null;
  actionValue: string | null;
  actionExpiresAt: string | null;
}

export interface LocalServerDetails {
  commandSummary: string;
  sourceUrl: string | null;
  secretEnv: string[];
  companion: CompanionStatus | null;
  install: JsonRecord | null;
}

function parseCompanionStatus(value: unknown): CompanionStatus {
  const raw = rec(value, 'companion');
  return {
    commandSummary: reqStr(raw, 'command_summary'),
    startWithBasil: reqBool(raw, 'start_with_basil'),
    fixedPort: optInt(raw, 'fixed_port'),
    secretEnv: strList(raw, 'secret_env'),
    status: reqStr(raw, 'status'),
    port: optInt(raw, 'port'),
    lastError: optStr(raw, 'last_error'),
    logTail: reqStr(raw, 'log_tail'),
    restartCount: reqInt(raw, 'restart_count'),
    hasProbe: optBool(raw, 'has_probe'),
    healthPhase: optStr(raw, 'health_phase'),
    healthMessage: optStr(raw, 'health_message'),
    actionKind: optStr(raw, 'action_kind'),
    actionValue: optStr(raw, 'action_value'),
    actionExpiresAt: optStr(raw, 'action_expires_at'),
  };
}

/** `LocalServerPayload.installPayload`: every address, hash, commit and command carried in full. */
function parseInstallPayload(value: unknown): JsonRecord {
  const raw = rec(value, 'install');
  return {
    phase: reqStr(raw, 'phase'),
    message: reqStr(raw, 'message'),
    ready: reqBool(raw, 'ready'),
    active: reqBool(raw, 'active'),
    artifact: optStr(raw, 'artifact'),
    requirement: optStr(raw, 'requirement'),
    canInstall: reqBool(raw, 'can_install'),
    detail: optStr(raw, 'detail'),
    requirements: list(raw.requirements, 'requirements', (item) => {
      const requirement = rec(item, 'requirement');
      return { name: reqStr(requirement, 'name'), reason: reqStr(requirement, 'reason'), forMethod: reqStr(requirement, 'for_method'), installCommand: optStr(requirement, 'install_command') };
    }),
    artifacts: list(raw.artifacts, 'artifacts', (item) => {
      const artifact = rec(item, 'artifact');
      return { name: reqStr(artifact, 'name'), expects: reqStr(artifact, 'expects'), ready: reqBool(artifact, 'ready'), sources: strList(artifact, 'sources') };
    }),
  };
}

function parseLocalServer(value: unknown): LocalServerDetails | null {
  if (value === undefined || value === null) return null;
  const raw = rec(value, 'local_server');
  return {
    commandSummary: reqStr(raw, 'command_summary'),
    sourceUrl: optStr(raw, 'source_url'),
    secretEnv: strList(raw, 'secret_env'),
    companion: raw.companion === undefined || raw.companion === null ? null : parseCompanionStatus(raw.companion),
    install: raw.install === undefined || raw.install === null ? null : parseInstallPayload(raw.install),
  };
}

export interface ConnectionTool {
  name: string;
  description: string | null;
  isReadOnlyHint: boolean;
  policy: string;
}

export interface McpConnection {
  id: string;
  friendlyName: string;
  description: string | null;
  serverUrl: string;
  enabled: boolean;
  registeredAt: string;
  lastToolRefreshAt: string | null;
  lastConnectionCheckAt: string | null;
  lastSuccessfulUseAt: string | null;
  lastConnectionStatus: string | null;
  lastConnectionStatusMessage: string | null;
  serverName: string | null;
  serverInstructions: string | null;
  authKind: string | null;
  tools: ConnectionTool[];
  localServer: LocalServerDetails | null;
  serverIconDataUrl: string | null;
  customIconDataUrl: string | null;
}

export function parseConnection(value: unknown): McpConnection {
  const raw = rec(value, 'connection');
  return {
    id: reqStr(raw, 'id'),
    friendlyName: reqStr(raw, 'friendly_name'),
    description: optStr(raw, 'description'),
    serverUrl: reqStr(raw, 'server_url'),
    enabled: reqBool(raw, 'enabled'),
    registeredAt: reqStr(raw, 'registered_at'),
    lastToolRefreshAt: optStr(raw, 'last_tool_refresh_at'),
    lastConnectionCheckAt: optStr(raw, 'last_connection_check_at'),
    lastSuccessfulUseAt: optStr(raw, 'last_successful_use_at'),
    lastConnectionStatus: optStr(raw, 'last_connection_status'),
    lastConnectionStatusMessage: optStr(raw, 'last_connection_status_message'),
    serverName: optStr(raw, 'server_name'),
    serverInstructions: optStr(raw, 'server_instructions'),
    authKind: optStr(raw, 'auth_kind'),
    tools: list(raw.tools, 'tools', (item) => {
      const tool = rec(item, 'tool');
      return { name: reqStr(tool, 'name'), description: optStr(tool, 'description'), isReadOnlyHint: reqBool(tool, 'is_read_only_hint'), policy: reqStr(tool, 'policy') };
    }),
    localServer: parseLocalServer(raw.local_server),
    serverIconDataUrl: optStr(raw, 'server_icon_data_url'),
    customIconDataUrl: optStr(raw, 'custom_icon_data_url'),
  };
}

export function parseConnections(response: unknown): McpConnection[] {
  return list(rec(response, 'connections').connections, 'connections', parseConnection);
}

export function parseCallLog(response: unknown): JsonRecord[] {
  return list(rec(response, 'call log').entries, 'entries', (item) => {
    const raw = rec(item, 'call log entry');
    return {
      id: reqStr(raw, 'id'),
      connectionId: reqStr(raw, 'connection_id'),
      serverUrl: reqStr(raw, 'server_url'),
      toolName: reqStr(raw, 'tool_name'),
      resultClassification: reqStr(raw, 'result_classification'),
      errorKind: optStr(raw, 'error_kind'),
      errorMessage: optStr(raw, 'error_message'),
      contentPreview: optStr(raw, 'content_preview'),
      startedAt: reqStr(raw, 'started_at'),
      completedAt: optStr(raw, 'completed_at'),
    };
  });
}

export interface GmailTransportState {
  saved: string;
  effective: string;
  pinnedByEnvironment: boolean;
}

export function parseGmailTransport(value: unknown): GmailTransportState {
  const raw = rec(value, 'gmail transport');
  return { saved: reqStr(raw, 'saved'), effective: reqStr(raw, 'effective'), pinnedByEnvironment: reqBool(raw, 'pinned_by_environment') };
}

export interface GitHubDeviceFlow {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  requestedScopes: string[];
}

export function parseDeviceFlowStart(value: unknown): GitHubDeviceFlow {
  const raw = rec(value, 'device flow');
  return { deviceCode: reqStr(raw, 'device_code'), userCode: reqStr(raw, 'user_code'), verificationUri: reqStr(raw, 'verification_uri'), expiresIn: reqInt(raw, 'expires_in'), interval: reqInt(raw, 'interval'), requestedScopes: strList(raw, 'requested_scopes') };
}

export interface DeviceFlowPoll {
  status: string;
  interval: number | null;
  connection: McpConnection | null;
  message: string | null;
}

export function parseDeviceFlowPoll(value: unknown): DeviceFlowPoll {
  const raw = rec(value, 'device flow poll');
  return { status: reqStr(raw, 'status'), interval: optInt(raw, 'interval'), connection: raw.connection === undefined || raw.connection === null ? null : parseConnection(raw.connection), message: optStr(raw, 'message') };
}

export interface ConnectionStatusResponse {
  connection: McpConnection;
  status: string;
  message: string;
  refreshedCredentials: boolean;
}

export function parseConnectionStatus(value: unknown): ConnectionStatusResponse {
  const raw = rec(value, 'connection status');
  reqStr(raw, 'checked_at');
  return { connection: parseConnection(raw.connection), status: reqStr(raw, 'status'), message: reqStr(raw, 'message'), refreshedCredentials: reqBool(raw, 'refreshed_credentials') };
}

export function parseAuthorizationUrl(value: unknown): string {
  return reqStr(rec(value, 'authorization'), 'authorization_url');
}

/** `LocalServerSecretKey.account`; must match `secret_account` in `local_server_secrets.py`. */
export function localServerSecretAccount(connectionId: string, name: string): string {
  return `${connectionId}.env.${name}`;
}

function unique(names: string[]): string[] {
  return [...new Set(names)];
}

export function declaredSecretNames(details: { secretEnv: string[]; companion?: { secretEnv: string[] } | null }): string[] {
  return unique([...details.secretEnv, ...(details.companion?.secretEnv ?? [])]);
}

/** `LocalServerCompanionMessages.failure`: the sentence when the background program is not usable. */
export function companionFailure(connection: McpConnection): string | null {
  const companion = connection.localServer?.companion;
  if (!companion) return null;
  if (companion.status === 'failed') {
    const reason = companion.lastError?.trim() ?? '';
    return reason || `The background program for ${connection.friendlyName} stopped unexpectedly.`;
  }
  if (companion.status === 'needs_secrets') return `The background program for ${connection.friendlyName} is missing a secret value.`;
  return null;
}

/** `LocalServerPayload.payload`; `isSecretSaved` receives the Keychain account of one secret. */
export function localServerPayload(details: LocalServerDetails | null, connectionId: string, isSecretSaved: (account: string) => boolean): JsonRecord | null {
  if (!details) return null;
  const secrets = (names: string[]) => names.map((name) => ({ name, saved: isSecretSaved(localServerSecretAccount(connectionId, name)) }));
  let companion: JsonRecord | null = null;
  if (details.companion) {
    const status = details.companion;
    companion = { status: status.status, port: status.port, lastError: status.lastError, logTail: status.logTail, restartCount: status.restartCount, startWithBasil: status.startWithBasil, fixedPort: status.fixedPort, secretEnv: secrets(status.secretEnv), commandSummary: status.commandSummary, hasProbe: status.hasProbe ?? false };
    if (status.healthPhase !== null) companion.health = { phase: status.healthPhase, message: status.healthMessage ?? '', actionKind: status.actionKind, actionValue: status.actionValue, actionExpiresAt: status.actionExpiresAt };
  }
  return { commandSummary: details.commandSummary, sourceUrl: details.sourceUrl, secretEnv: secrets(details.secretEnv), companion, install: details.install };
}

export function connectionPayload(connection: McpConnection, isSecretSaved: (account: string) => boolean): JsonRecord {
  return {
    id: connection.id,
    friendlyName: connection.friendlyName,
    description: connection.description,
    serverUrl: connection.serverUrl,
    enabled: connection.enabled,
    registeredAt: connection.registeredAt,
    lastToolRefreshAt: connection.lastToolRefreshAt,
    lastConnectionCheckAt: connection.lastConnectionCheckAt,
    lastSuccessfulUseAt: connection.lastSuccessfulUseAt,
    lastConnectionStatus: connection.lastConnectionStatus,
    lastConnectionStatusMessage: connection.lastConnectionStatusMessage,
    serverName: connection.serverName,
    serverInstructions: connection.serverInstructions,
    authKind: connection.authKind ?? 'manual_token',
    serverIconDataUrl: connection.serverIconDataUrl,
    customIconDataUrl: connection.customIconDataUrl,
    localServer: localServerPayload(connection.localServer, connection.id, isSecretSaved),
    tools: connection.tools.map((tool) => ({ name: tool.name, description: tool.description, isReadOnlyHint: tool.isReadOnlyHint, policy: tool.policy })),
  };
}
