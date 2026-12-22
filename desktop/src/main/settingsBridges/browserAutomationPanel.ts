import { asArray, asRecord, bool, errorMessage, logMalformed, num, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilBrowserAutomationSettingsBridge';

const SENSITIVE_FILL_POLICIES = new Set(['never', 'ask_every_time', 'approved_domains']);
const FOREGROUND_CONTROL_POLICIES = new Set(['background_only', 'ask_before_foreground', 'allow_foreground_when_needed']);
const SESSION_MODES = new Set(['user_browser', 'basil_automation_browser']);
const PREFERRED_BROWSERS = new Set(['system_default', 'chrome', 'edge', 'safari']);

/** `BrowserAutomationSettingsPayloadBuilder.makeSettingsPayload` over the backend's snake_case settings. */
export function browserAutomationPayload(raw: unknown): JsonRecord {
  const s = asRecord(raw);
  return {
    sensitiveFillPolicy: str(s.sensitive_fill_policy),
    foregroundControlPolicy: str(s.foreground_control_policy),
    defaultSessionMode: str(s.default_session_mode),
    preferredUserBrowser: str(s.preferred_user_browser),
    approvedSensitiveFillDomains: asArray(s.approved_sensitive_fill_domains).map((entry) => {
      const approval = asRecord(entry);
      return {
        domain: str(approval.domain),
        createdAt: str(approval.created_at),
        lastUsed: str(approval.last_used),
        useCount: num(approval.use_count),
        allowSensitiveFill: bool(approval.allow_sensitive_fill),
      };
    }),
    showActionHighlights: bool(s.show_action_highlights),
    recordBrowserActionTrace: bool(s.record_browser_action_trace),
    allowVisualFallback: bool(s.allow_visual_fallback),
  };
}

interface FieldIntent {
  bodyKey: string;
  settingKey: string;
  allowed: ReadonlySet<string> | 'boolean';
  failure: string;
}

const FIELD_INTENTS: Record<string, FieldIntent> = {
  requestUpdateSensitiveFillPolicy: { bodyKey: 'policy', settingKey: 'sensitive_fill_policy', allowed: SENSITIVE_FILL_POLICIES, failure: 'Failed to update the sensitive fill policy.' },
  requestUpdateForegroundControlPolicy: { bodyKey: 'policy', settingKey: 'foreground_control_policy', allowed: FOREGROUND_CONTROL_POLICIES, failure: 'Failed to update the foreground control policy.' },
  requestUpdateDefaultSessionMode: { bodyKey: 'sessionMode', settingKey: 'default_session_mode', allowed: SESSION_MODES, failure: 'Failed to update the default browser session.' },
  requestUpdatePreferredUserBrowser: { bodyKey: 'browser', settingKey: 'preferred_user_browser', allowed: PREFERRED_BROWSERS, failure: 'Failed to update the preferred browser.' },
  requestUpdateShowActionHighlights: { bodyKey: 'enabled', settingKey: 'show_action_highlights', allowed: 'boolean', failure: 'Failed to update action highlights.' },
  requestUpdateRecordBrowserActionTrace: { bodyKey: 'enabled', settingKey: 'record_browser_action_trace', allowed: 'boolean', failure: 'Failed to update action trace recording.' },
  requestUpdateAllowVisualFallback: { bodyKey: 'enabled', settingKey: 'allow_visual_fallback', allowed: 'boolean', failure: 'Failed to update visual fallback.' },
};

/** Ports `BrowserAutomationSettingsViewModel` and `SettingsShellWindowController+BrowserAutomationSettings`. */
export class BrowserAutomationSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private settings: JsonRecord | null = null;
  private loadError: string | null = null;
  private loadGeneration = 0;

  constructor(private readonly deps: SettingsPanelDeps) {}

  async handleReady(windowId: string): Promise<void> {
    const generation = ++this.loadGeneration;
    await this.load();
    if (generation !== this.loadGeneration) return;
    if (this.loadError || !this.settings) {
      this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: this.loadError ?? 'Failed to load browser automation settings.' });
      return;
    }
    this.deps.emit(windowId, BRIDGE, { ...this.stateEvent('init'), protocolVersion: 1 });
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    const type = str(body.type);
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('BROWSER_AUTOMATION_SETTINGS', type);
    const field = FIELD_INTENTS[type];
    let actionError: string | null = null;
    let succeeded: boolean;
    let failure: string;
    if (field) {
      const value = body[field.bodyKey];
      const valid = field.allowed === 'boolean' ? typeof value === 'boolean' : typeof value === 'string' && field.allowed.has(value);
      if (!valid) return logMalformed('BROWSER_AUTOMATION_SETTINGS', type);
      failure = field.failure;
      try {
        const response = asRecord(await this.deps.api.putJson<unknown>('/settings/browser-automation', { [field.settingKey]: value }));
        this.settings = asRecord(response.updated_settings);
      } catch (error) {
        actionError = `Failed to update browser automation settings: ${errorMessage(error, 'the request failed')}`;
      }
      // Judge success from the action's own result before the refresh, so an unrelated reload failure cannot mask a real success.
      succeeded = actionError === null && this.settings?.[field.settingKey] === value;
    } else if (type === 'requestRemoveRememberedDomain') {
      if (typeof body.domain !== 'string') return logMalformed('BROWSER_AUTOMATION_SETTINGS', type);
      failure = 'Failed to remove the domain.';
      try {
        await this.deps.api.deleteJson(`/settings/browser-automation/sensitive-domains/${encodeURIComponent(body.domain)}`);
      } catch (error) {
        actionError = `Failed to remove ${body.domain}: ${errorMessage(error, 'the request failed')}`;
      }
      succeeded = actionError === null;
    } else if (type === 'requestClearAutomationBrowserProfile') {
      failure = 'Failed to clear the automation browser profile.';
      try {
        await this.deps.api.postJson('/settings/browser-automation/automation-browser-profile/clear', {});
      } catch (error) {
        actionError = `Failed to clear Basil Automation Browser profile: ${errorMessage(error, 'the request failed')}`;
      }
      succeeded = actionError === null;
    } else {
      return logMalformed('BROWSER_AUTOMATION_SETTINGS', type);
    }
    await this.load();
    this.deps.emit(windowId, BRIDGE, this.stateEvent('snapshot'));
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: succeeded ? 'success' : 'error', ...(succeeded ? {} : { message: actionError ?? failure }) });
  }

  private async load(): Promise<void> {
    this.loadError = null;
    try {
      this.settings = asRecord(asRecord(await this.deps.api.getJson<unknown>('/settings/browser-automation')).settings);
    } catch (error) {
      this.loadError = `Failed to load browser automation settings: ${errorMessage(error, 'the request failed')}`;
    }
  }

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    return { type, isLoading: false, ...(this.settings ? { settings: browserAutomationPayload(this.settings) } : {}) };
  }
}
