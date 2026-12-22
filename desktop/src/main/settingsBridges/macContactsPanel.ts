import { asRecord, attempt, bool, intentResult, logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilMacContactsSettingsBridge';

/** `MacContactsStatusResponse` as the page's `fields`. */
export function macContactsFields(raw: unknown): JsonRecord {
  const status = asRecord(raw);
  return {
    available: bool(status.available),
    preferenceEnabled: bool(status.preference_enabled),
    authorizationStatus: str(status.authorization_status, 'unknown'),
    canLookup: bool(status.can_lookup),
    detail: typeof status.detail === 'string' ? status.detail : null,
  };
}

/** The Contacts sub-tab, ported from `SettingsShellWindowController+MacContactsSettings.swift`. */
export class MacContactsSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);

  constructor(private readonly deps: SettingsPanelDeps) {}

  async handleReady(windowId: string): Promise<void> {
    const status = await attempt(() => this.deps.api.getJson<unknown>('/personalization/contacts/mac/status'));
    if (status === null) {
      this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: 'Failed to load Contacts access.' });
      return;
    }
    this.deps.emit(windowId, BRIDGE, { type: 'init', protocolVersion: 1, fields: macContactsFields(status) });
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    const requestId = requestIdOf(body);
    if (body.type !== 'updateEnabled' || !requestId || typeof body.enabled !== 'boolean') {
      logMalformed('MAC_CONTACTS_SETTINGS', str(body.type));
      return;
    }
    const enabled = body.enabled;
    try {
      if (enabled) {
        const access = asRecord(await this.deps.api.postJson<unknown>('/personalization/contacts/mac/request-access'));
        if (access.available !== true || !['authorized', 'limited'].includes(str(access.authorization_status))) {
          this.deps.emit(windowId, BRIDGE, { type: 'snapshot', fields: macContactsFields(access) });
          this.deps.emit(windowId, BRIDGE, intentResult(requestId, false, 'Contacts access was not granted.'));
          return;
        }
      }
      await this.deps.api.putJson('/settings/behavior', { allow_mac_contacts_for_generation: enabled });
      const status = await this.deps.api.getJson<unknown>('/personalization/contacts/mac/status');
      this.deps.emit(windowId, BRIDGE, { type: 'snapshot', fields: macContactsFields(status) });
      this.deps.emit(windowId, BRIDGE, intentResult(requestId, true));
    } catch {
      this.deps.emit(windowId, BRIDGE, intentResult(requestId, false, 'Failed to update Contacts access.'));
    }
  }
}
