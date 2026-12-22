import { BASIL_BUNDLE_IDENTIFIER } from '../appIdentity';
import { parentBundleId } from '../windowCapture/windowCaptureService';
import { asArray, asRecord, bool, errorMessage, logMalformed, num, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilMeetingDetectionSettingsBridge';

/** The app's bundle id, which the Excluded Apps picker must never let the person remove. */
export const BASIL_REQUIRED_BUNDLE_IDS: readonly string[] = [BASIL_BUNDLE_IDENTIFIER];

export { parentBundleId };

function uniquePreservingOrder(values: string[]): string[] {
  return [...new Set(values)];
}

export interface AppCatalogDeps {
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}

/** The helper's `apps.*` lists for the Excluded Apps pickers; an unavailable helper yields an empty list. */
export async function helperApps(deps: AppCatalogDeps, method: 'apps.available' | 'apps.search' | 'apps.resolve', params: Record<string, unknown> = {}): Promise<JsonRecord[]> {
  try {
    return asArray(asRecord(await deps.forwardToNativeHelper(method, params)).apps).map(asRecord);
  } catch {
    return [];
  }
}

/** Name and icon for each saved bundle id; without the helper, each id still gets a row named from its last component, as `AudioAppNameResolver` falls back. */
export async function resolveExcludedApps(deps: AppCatalogDeps, bundleIds: string[]): Promise<JsonRecord[]> {
  if (bundleIds.length === 0) return [];
  const resolved = await helperApps(deps, 'apps.resolve', { bundleIds });
  if (resolved.length === bundleIds.length) return resolved;
  return bundleIds.map((raw) => {
    const bundleId = parentBundleId(raw);
    const last = bundleId.split('.').pop() ?? '';
    return { bundleId, name: last ? last[0].toUpperCase() + last.slice(1).toLowerCase() : 'Unknown App', iconDataUrl: null };
  });
}

interface MeetingDetectionState {
  enabled: boolean;
  mode: string;
  pollSeconds: number;
  excludedBundleIds: string[];
  excludedAppNames: string[];
  cooldownMinutes: number;
  useCalendarEnrichment: boolean;
  requireCalendarMatch: boolean;
  autoEnd: boolean;
  inactivityTimeoutMinutes: number;
}

export function parseMeetingDetectionSettings(raw: unknown): MeetingDetectionState {
  const s = asRecord(raw);
  return {
    enabled: bool(s.enabled),
    mode: str(s.mode, 'prompt'),
    pollSeconds: num(s.poll_seconds, 10),
    excludedBundleIds: uniquePreservingOrder(asArray(s.excluded_bundle_ids).filter((id): id is string => typeof id === 'string').map(parentBundleId)),
    excludedAppNames: asArray(s.excluded_app_names).filter((name): name is string => typeof name === 'string'),
    cooldownMinutes: num(s.cooldown_minutes, 10),
    useCalendarEnrichment: bool(s.use_calendar_enrichment),
    requireCalendarMatch: bool(s.require_calendar_match),
    autoEnd: bool(s.auto_end),
    inactivityTimeoutMinutes: num(s.inactivity_timeout_minutes, 2),
  };
}

interface UpdatePlan {
  patch: JsonRecord;
  success: string;
  failure: string;
}

/** Ports `MeetingDetectionSettingsViewModel` and `SettingsShellWindowController+MeetingDetectionSettings`. */
export class MeetingDetectionSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private state: MeetingDetectionState = parseMeetingDetectionSettings({});
  private loadGeneration = 0;

  constructor(private readonly deps: SettingsPanelDeps & AppCatalogDeps & { onSettingsChanged: () => void }) {}

  async handleReady(windowId: string): Promise<void> {
    const generation = ++this.loadGeneration;
    try {
      this.state = parseMeetingDetectionSettings(asRecord(await this.deps.api.getJson<unknown>('/settings/meeting-detection')).settings);
    } catch (error) {
      if (generation !== this.loadGeneration) return;
      this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: `Error loading Meeting/Call Detection settings: ${errorMessage(error, 'the request failed')}` });
      return;
    }
    if (generation !== this.loadGeneration) return;
    const [event, availableApps] = await Promise.all([this.stateEvent('init'), helperApps(this.deps, 'apps.available')]);
    this.deps.emit(windowId, BRIDGE, { ...event, protocolVersion: 1, availableApps });
  }

  /** Home's quick toggle: reloads the saved settings, then saves the change the way this tab does. */
  async setEnabled(enabled: boolean): Promise<boolean> {
    try {
      this.state = parseMeetingDetectionSettings(asRecord(await this.deps.api.getJson<unknown>('/settings/meeting-detection')).settings);
      const response = asRecord(await this.deps.api.putJson<unknown>('/settings/meeting-detection', { enabled }));
      this.state = parseMeetingDetectionSettings(response.updated_settings);
      this.deps.onSettingsChanged();
      return true;
    } catch {
      return false;
    }
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    const type = str(body.type);
    if (type === 'requestAvailableApps') {
      this.deps.emit(windowId, BRIDGE, { type: 'availableApps', availableApps: await helperApps(this.deps, 'apps.available') });
      return;
    }
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('MEETING_DETECTION_SETTINGS', type);
    if (type === 'requestSearchApps') {
      if (typeof body.query !== 'string') return logMalformed('MEETING_DETECTION_SETTINGS', type);
      const query = body.query.trim();
      const apps = query ? await helperApps(this.deps, 'apps.search', { query }) : [];
      this.deps.emit(windowId, BRIDGE, { type: 'searchAppsResults', requestId, apps });
      return;
    }
    const plan = await this.planFor(type, body);
    if (plan === undefined) return logMalformed('MEETING_DETECTION_SETTINGS', type);
    let failed = false;
    let message: string | null = null;
    if (plan) {
      try {
        const response = asRecord(await this.deps.api.putJson<unknown>('/settings/meeting-detection', plan.patch));
        this.state = parseMeetingDetectionSettings(response.updated_settings);
        message = plan.success;
        this.deps.onSettingsChanged();
      } catch (error) {
        failed = true;
        message = `${plan.failure}: ${errorMessage(error, 'the request failed')}`;
      }
    }
    this.deps.emit(windowId, BRIDGE, await this.stateEvent('snapshot'));
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: failed ? 'error' : 'success', ...(message ? { message } : {}) });
  }

  /** The update for one intent, null for a no-op (an already excluded app), or undefined for a malformed intent. */
  private async planFor(type: string, body: JsonRecord): Promise<UpdatePlan | null | undefined> {
    const flag = typeof body.enabled === 'boolean' ? body.enabled : null;
    const numberOf = (key: string) => (typeof body[key] === 'number' && Number.isFinite(body[key]) ? (body[key] as number) : null);
    switch (type) {
      case 'requestUpdateEnabled':
        if (flag === null) return undefined;
        return { patch: { enabled: flag }, success: flag ? 'Meeting/Call Detection enabled.' : 'Meeting/Call Detection disabled.', failure: 'Error updating Meeting/Call Detection enabled state' };
      case 'requestUpdateMode':
        if (body.mode !== 'prompt' && body.mode !== 'auto_start') return undefined;
        return { patch: { mode: body.mode }, success: 'Meeting/Call Detection mode updated.', failure: 'Error updating Meeting/Call Detection mode' };
      case 'requestUpdatePollSeconds': {
        const seconds = numberOf('pollSeconds');
        if (seconds === null) return undefined;
        return { patch: { poll_seconds: Math.min(Math.max(seconds, 1), 600) }, success: 'Meeting/Call Detection poll interval updated.', failure: 'Error updating Meeting/Call Detection poll interval' };
      }
      case 'requestUpdateCooldownMinutes': {
        const minutes = numberOf('cooldownMinutes');
        if (minutes === null) return undefined;
        return { patch: { cooldown_minutes: minutes }, success: 'Meeting/Call Detection cooldown updated.', failure: 'Error updating Meeting/Call Detection cooldown' };
      }
      case 'requestUpdateUseCalendarEnrichment':
        if (flag === null) return undefined;
        if (flag) await this.requestCalendarAccess();
        return { patch: { use_calendar_enrichment: flag }, success: 'Calendar enrichment updated.', failure: 'Error updating calendar enrichment' };
      case 'requestUpdateRequireCalendarMatch':
        if (flag === null) return undefined;
        if (flag) await this.requestCalendarAccess();
        return { patch: { require_calendar_match: flag }, success: 'Calendar match requirement updated.', failure: 'Error updating calendar match requirement' };
      case 'requestUpdateAutoEnd':
        if (flag === null) return undefined;
        return { patch: { auto_end: flag }, success: 'Auto-end updated.', failure: 'Error updating auto-end' };
      case 'requestUpdateInactivityTimeoutMinutes': {
        const minutes = numberOf('minutes');
        if (minutes === null) return undefined;
        return { patch: { inactivity_timeout_minutes: Math.min(Math.max(minutes, 0), 600) }, success: 'Inactivity timeout updated.', failure: 'Error updating inactivity timeout' };
      }
      case 'requestUpdateExcludedAppNames': {
        if (!Array.isArray(body.excludedAppNames) || !body.excludedAppNames.every((name) => typeof name === 'string')) return undefined;
        const names = (body.excludedAppNames as string[]).flatMap((name) => name.split('\n')).map((name) => name.trim()).filter(Boolean);
        return { patch: { excluded_app_names: names }, success: 'Meeting/Call Detection exclusions updated.', failure: 'Error updating Meeting/Call Detection exclusions' };
      }
      case 'requestAddExcludedBundleId':
      case 'requestRemoveExcludedBundleId': {
        if (typeof body.bundleId !== 'string') return undefined;
        const normalized = parentBundleId(body.bundleId);
        let next: string[];
        if (type === 'requestAddExcludedBundleId') {
          if (!normalized || this.state.excludedBundleIds.includes(normalized)) return null;
          next = [...this.state.excludedBundleIds, normalized];
        } else {
          next = this.state.excludedBundleIds.filter((id) => id !== normalized);
        }
        const ids = uniquePreservingOrder(next.map((id) => parentBundleId(id.trim())).filter(Boolean));
        return { patch: { excluded_bundle_ids: ids }, success: 'Excluded bundle IDs updated.', failure: 'Error updating excluded bundle IDs' };
      }
      default:
        return undefined;
    }
  }

  /** `MeetingDetectionCalendarAccess.requestIfNeeded`: shows the Calendar prompt only while access is undecided. */
  private async requestCalendarAccess(): Promise<void> {
    try {
      const status = asRecord(await this.deps.forwardToNativeHelper('system.checkPermissions', {}));
      if (status.calendar === 'not_determined') await this.deps.forwardToNativeHelper('system.requestPermission', { permission: 'calendar' });
    } catch {
      // The setting still saves; calendar enrichment simply finds no events without access.
    }
  }

  private async stateEvent(type: 'init' | 'snapshot'): Promise<JsonRecord> {
    const s = this.state;
    return {
      type,
      settings: {
        enabled: s.enabled,
        mode: s.mode,
        pollSeconds: s.pollSeconds,
        excludedBundleIds: [...s.excludedBundleIds],
        excludedAppNames: [...s.excludedAppNames],
        cooldownMinutes: s.cooldownMinutes,
        useCalendarEnrichment: s.useCalendarEnrichment,
        requireCalendarMatch: s.requireCalendarMatch,
        autoEnd: s.autoEnd,
        inactivityTimeoutMinutes: s.inactivityTimeoutMinutes,
      },
      excludedApps: await resolveExcludedApps(this.deps, s.excludedBundleIds),
      requiredBundleIds: [...BASIL_REQUIRED_BUNDLE_IDS],
    };
  }
}
