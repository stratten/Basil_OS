import { asArray, asRecord, bool, errorMessage, intentResult, logMalformed, optionalStr, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilPhoneControlSettingsBridge';
const BASE = '/api/v1/substrate';
const POLL_MS = 3000;
const TRANSPORTS = new Set(['none', 'local_folder', 'dropbox', 'google_drive']);
const POLICIES = new Set(['all', 'low_medium_only', 'none']);
const TRUST_LEVELS = new Set(['confirm', 'folder_access']);

/** The page's patch keys, mapped to the backend's snake_case settings. Only these can change; anything else makes the whole intent malformed. */
const PATCH_KEYS: Readonly<Record<string, { key: string; kind: 'boolean' | 'string' | 'transport' | 'policy' }>> = {
  enabled: { key: 'enabled', kind: 'boolean' },
  trustFolderAccess: { key: 'trust_folder_access', kind: 'boolean' },
  encryptDocuments: { key: 'encrypt_documents', kind: 'boolean' },
  transport: { key: 'transport', kind: 'transport' },
  defaultApprovalPolicy: { key: 'default_approval_policy', kind: 'policy' },
  localFolderPath: { key: 'local_folder_path', kind: 'string' },
  dropboxAppKey: { key: 'dropbox_app_key', kind: 'string' },
  googleClientId: { key: 'google_client_id', kind: 'string' },
  googleClientSecret: { key: 'google_client_secret', kind: 'string' },
};

/** Returns the backend body for a page patch, or null when any field is unknown or has the wrong type. */
export function settingsPatchBody(raw: unknown): JsonRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as JsonRecord);
  if (entries.length === 0) return null;
  const body: JsonRecord = {};
  for (const [name, value] of entries) {
    const spec = PATCH_KEYS[name];
    if (!spec) return null;
    const valid =
      spec.kind === 'boolean' ? typeof value === 'boolean' :
      spec.kind === 'transport' ? typeof value === 'string' && TRANSPORTS.has(value) :
      spec.kind === 'policy' ? typeof value === 'string' && POLICIES.has(value) :
      typeof value === 'string';
    if (!valid) return null;
    body[spec.key] = value;
  }
  return body;
}

/** The backend's `/status` response in the page's camelCase shape. */
export function phoneControlPayload(raw: unknown): JsonRecord {
  const status = asRecord(raw);
  const settings = asRecord(status.settings);
  const dropbox = asRecord(status.dropbox);
  const googleDrive = asRecord(status.google_drive);
  const service = status.service === null || status.service === undefined ? null : asRecord(status.service);
  const pairing = service && service.pairing ? asRecord(service.pairing) : null;
  return {
    state: str(status.state, 'off'),
    detail: str(status.detail),
    settings: {
      enabled: bool(settings.enabled),
      transport: str(settings.transport, 'none'),
      localFolderPath: str(settings.local_folder_path),
      defaultApprovalPolicy: str(settings.default_approval_policy, 'all'),
      trustFolderAccess: bool(settings.trust_folder_access),
      encryptDocuments: bool(settings.encrypt_documents),
      dropboxAppKey: str(settings.dropbox_app_key),
      googleClientId: str(settings.google_client_id),
    },
    dropbox: { signedIn: bool(dropbox.signed_in), builtIn: bool(dropbox.built_in), usingOwnApp: bool(dropbox.using_own_app), state: str(dropbox.state, 'idle'), detail: str(dropbox.detail) },
    googleDrive: { signedIn: bool(googleDrive.signed_in), hasSecret: bool(googleDrive.has_secret), builtIn: bool(googleDrive.built_in), usingOwnApp: bool(googleDrive.using_own_app), state: str(googleDrive.state, 'idle'), detail: str(googleDrive.detail) },
    service: service && {
      lastError: str(service.last_error),
      lastPassAt: optionalStr(service.last_pass_at),
      diagnostics: asArray(service.diagnostics).filter((line): line is string => typeof line === 'string'),
      encrypted: bool(service.encrypted),
      pairing: pairing && { trustLevel: str(pairing.trust_level), code: str(pairing.code), expiresAt: str(pairing.expires_at) },
      pendingConfirmations: asArray(service.pending_confirmations).map((entry) => {
        const item = asRecord(entry);
        return { requestId: str(item.request_id), peerId: str(item.peer_id), displayName: str(item.display_name), platform: str(item.platform), expiresAt: str(item.expires_at) };
      }),
    },
    peers: asArray(status.peers).map((entry) => {
      const peer = asRecord(entry);
      return {
        peerId: str(peer.peer_id), displayName: str(peer.display_name), platform: str(peer.platform), pairedAt: optionalStr(peer.paired_at),
        revokedAt: optionalStr(peer.revoked_at), lastSeenAt: optionalStr(peer.last_seen_at), approvalPolicy: str(peer.approval_policy),
      };
    }),
    audit: asArray(status.audit).map((entry) => {
      const item = asRecord(entry);
      return { at: str(item.at), event: str(item.event), peerId: optionalStr(item.peer_id), detail: optionalStr(item.detail) };
    }),
  };
}

export interface PhoneControlPanelDeps extends SettingsPanelDeps {
  confirmDestructive: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
  pickFolder: () => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
}

/** The Settings "Work from Anywhere" tab: switches the feature on, picks the shared storage, runs pairing, and revokes devices. Every request goes through the host-only `/api/v1/substrate` routes. */
export class PhoneControlSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private status: JsonRecord | null = null;
  private loadGeneration = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: PhoneControlPanelDeps) {}

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    return { type, ...(type === 'init' ? { protocolVersion: 1 } : {}), isLoading: false, status: this.status };
  }

  private async load(): Promise<string | null> {
    try {
      this.status = phoneControlPayload(await this.deps.api.getJson<unknown>(`${BASE}/status`));
      return null;
    } catch (error) {
      return `Failed to load Work from Anywhere: ${errorMessage(error, 'the request failed')}`;
    }
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    const generation = ++this.loadGeneration;
    const failure = await this.load();
    if (generation !== this.loadGeneration) return;
    if (failure || !this.status) {
      this.send({ type: 'loadError', message: failure ?? 'Failed to load Work from Anywhere.' });
      return;
    }
    this.send(this.stateEvent('init'));
    this.startPolling();
  }

  /** The pairing code, waiting confirmations and device list change on their own, so the open page refreshes quietly. */
  private startPolling(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.refresh();
    }, POLL_MS);
  }

  private async refresh(): Promise<void> {
    if (!this.windowId) return;
    const before = JSON.stringify(this.status);
    if ((await this.load()) !== null) return;
    if (JSON.stringify(this.status) !== before) this.send(this.stateEvent('snapshot'));
  }

  handleSettingsClosed(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.windowId = null;
    this.loadGeneration += 1;
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('PHONE_CONTROL', type);
    let failure: string | null;
    switch (type) {
      case 'requestUpdateSettings': {
        const patch = settingsPatchBody(body.patch);
        if (!patch) return logMalformed('PHONE_CONTROL', type);
        failure = await this.call('PUT', `${BASE}/settings`, patch, 'Failed to save the setting');
        break;
      }
      case 'requestChooseFolder': {
        const folder = await this.deps.pickFolder();
        if (!folder) {
          this.send(intentResult(requestId, true));
          return;
        }
        failure = await this.call('PUT', `${BASE}/settings`, { local_folder_path: folder }, 'Failed to save the folder');
        break;
      }
      case 'requestStartPairing': {
        if (typeof body.trustLevel !== 'string' || !TRUST_LEVELS.has(body.trustLevel)) return logMalformed('PHONE_CONTROL', type);
        failure = await this.call('POST', `${BASE}/pairing/start`, { trust_level: body.trustLevel }, 'Failed to start pairing');
        break;
      }
      case 'requestStopPairing':
        failure = await this.call('POST', `${BASE}/pairing/stop`, {}, 'Failed to stop pairing');
        break;
      case 'requestConfirmPairing':
      case 'requestDenyPairing': {
        if (typeof body.pairingRequestId !== 'string' || !body.pairingRequestId) return logMalformed('PHONE_CONTROL', type);
        const action = type === 'requestConfirmPairing' ? 'confirm' : 'deny';
        failure = await this.call('POST', `${BASE}/pairing/${action}`, { request_id: body.pairingRequestId }, `Failed to ${action} the device`);
        break;
      }
      case 'requestRevokeDevice': {
        if (typeof body.peerId !== 'string' || !body.peerId) return logMalformed('PHONE_CONTROL', type);
        const name = str(body.displayName, 'this device');
        const approved = await this.deps.confirmDestructive(`Remove ${name}?`, `${name} will no longer be able to see or control your tasks. Encrypted documents are re-keyed so it cannot read new ones.`, 'Remove');
        if (!approved) {
          this.send(intentResult(requestId, true));
          return;
        }
        failure = await this.call('POST', `${BASE}/peers/${encodeURIComponent(body.peerId)}/revoke`, {}, 'Failed to remove the device');
        break;
      }
      case 'requestConnectDropbox':
        failure = await this.connectDropbox();
        break;
      case 'requestDisconnectDropbox': {
        const approved = await this.deps.confirmDestructive('Disconnect Dropbox?', 'Basil stops syncing to Dropbox and forgets its sign-in. Files already in your Dropbox folder are left where they are.', 'Disconnect');
        if (!approved) {
          this.send(intentResult(requestId, true));
          return;
        }
        failure = await this.call('POST', `${BASE}/dropbox/disconnect`, {}, 'Failed to disconnect Dropbox');
        break;
      }
      case 'requestConnectGoogleDrive':
        failure = await this.connectGoogleDrive();
        break;
      case 'requestDisconnectGoogleDrive': {
        const approved = await this.deps.confirmDestructive('Disconnect Google Drive?', 'Basil stops syncing to Google Drive and forgets its sign-in. Files already in your Drive folder are left where they are.', 'Disconnect');
        if (!approved) {
          this.send(intentResult(requestId, true));
          return;
        }
        failure = await this.call('POST', `${BASE}/google-drive/disconnect`, {}, 'Failed to disconnect Google Drive');
        break;
      }
      default:
        return logMalformed('PHONE_CONTROL', type);
    }
    await this.load();
    this.send(this.stateEvent('snapshot'));
    this.send(intentResult(requestId, failure === null, failure));
  }

  private async call(method: 'PUT' | 'POST', path: string, body: JsonRecord, prefix: string): Promise<string | null> {
    try {
      if (method === 'PUT') await this.deps.api.putJson(path, body);
      else await this.deps.api.postJson(path, body);
      return null;
    } catch (error) {
      return `${prefix}: ${errorMessage(error, 'the request failed')}`;
    }
  }

  private async connectGoogleDrive(): Promise<string | null> {
    try {
      const response = asRecord(await this.deps.api.postJson<unknown>(`${BASE}/google-drive/connect`, {}));
      const url = str(response.authorize_url);
      if (!url.startsWith('https://accounts.google.com/')) return 'Basil received an unexpected sign-in address from Google Drive setup.';
      await this.deps.openExternal(url);
      return null;
    } catch (error) {
      return `Failed to start the Google Drive sign-in: ${errorMessage(error, 'the request failed')}`;
    }
  }

  private async connectDropbox(): Promise<string | null> {
    try {
      const response = asRecord(await this.deps.api.postJson<unknown>(`${BASE}/dropbox/connect`, {}));
      const url = str(response.authorize_url);
      if (!url.startsWith('https://www.dropbox.com/')) return 'Basil received an unexpected sign-in address from Dropbox setup.';
      await this.deps.openExternal(url);
      return null;
    } catch (error) {
      return `Failed to start the Dropbox sign-in: ${errorMessage(error, 'the request failed')}`;
    }
  }
}
