import type { BackendHotkeyBinding } from '../hotkeys/hotkeySync';
import { HOTKEY_ROW_CATALOG } from '../hotkeys/hotkeySync';
import { desktopShortcutSet } from '../hotkeys/desktopShortcutConflicts';
import { systemShortcutConflicts, systemConflictPayload, type HotkeySystemState } from '../hotkeys/hotkeyConflicts';
import { bindingFromBackend, bindingFromPage, bindingPayload, bindingToBackend, defaultBinding, parseDisplayString, type HotkeyBinding } from '../hotkeys/hotkeyModel';
import type { HotkeyRecorder } from '../hotkeys/hotkeyRecorder';
import { asRecord, requestIdOf, str, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilHotkeySettingsBridge';

export interface HotkeySettingsPanelDeps extends SettingsPanelDeps {
  recorder: HotkeyRecorder;
  readSystemState(): Promise<HotkeySystemState>;
  /** `HotkeyService.refreshHotkeys`: the helper picks up saved keys and the monitoring switch. */
  refreshHotkeys(): Promise<void>;
}

/** Port of the Hotkeys tab wiring in `SettingsShellWindowController` with `HotkeySettingsWebView+OutgoingBridge`. */
export class HotkeySettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private bindings: Record<string, HotkeyBinding> = {};
  private enableMonitoringAtStartup = true;
  private windowId: string | null = null;

  constructor(private readonly deps: HotkeySettingsPanelDeps) {}

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    if (await this.load()) await this.sendRows(windowId, 'init');
    else this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: 'Failed to load hotkey settings.' });
  }

  /** `reloadHotkeySettingsAndSendSnapshot`: another surface, such as setup, changed the keys while the tab is open. */
  async refreshFromBackend(): Promise<void> {
    if (this.windowId && (await this.load())) await this.sendRows(this.windowId, 'snapshot');
  }

  handleSettingsClosed(): void {
    this.windowId = null;
    this.deps.recorder.cancel();
  }

  async handleIntent(windowId: string, _handlerName: string, body: Record<string, unknown>): Promise<void> {
    const type = str(body.type);
    if (type === 'startCapture') return this.startCapture(windowId, str(body.id));
    if (type === 'cancelCapture') {
      this.deps.recorder.cancel();
      return;
    }
    const requestId = requestIdOf(body);
    if (!requestId) {
      // eslint-disable-next-line no-console
      console.warn(`[BasilDesktop] Malformed Hotkeys intent: ${type}`);
      return;
    }
    if (type === 'saveBinding') return this.saveBinding(windowId, requestId, str(body.id), body.binding);
    if (type === 'toggleEnableMonitoring' && typeof body.enabled === 'boolean') return this.setMonitoring(windowId, requestId, body.enabled);
    // eslint-disable-next-line no-console
    console.warn(`[BasilDesktop] Malformed Hotkeys intent: ${type}`);
  }

  private async load(): Promise<boolean> {
    try {
      const [hotkeys, behavior] = await Promise.all([
        this.deps.api.getJson<{ settings?: Record<string, BackendHotkeyBinding> }>('/settings/hotkeys'),
        this.deps.api.getJson<{ settings?: Record<string, unknown> }>('/settings/behavior'),
      ]);
      const settings = asRecord(hotkeys?.settings) as Record<string, BackendHotkeyBinding>;
      this.bindings = Object.fromEntries(Object.entries(settings).map(([id, raw]) => [id, bindingFromBackend(raw)]));
      this.enableMonitoringAtStartup = asRecord(behavior?.settings).enable_monitoring_at_startup !== false;
      return true;
    } catch {
      return false;
    }
  }

  private async sendRows(windowId: string, type: 'init' | 'snapshot'): Promise<void> {
    const effective = Object.fromEntries(HOTKEY_ROW_CATALOG.map((row) => [row.id, this.bindings[row.id] ?? defaultBinding(row.id)]));
    const system = await this.deps.readSystemState();
    const conflicts = systemShortcutConflicts(effective, HOTKEY_ROW_CATALOG, system.symbolicHotKeys, system.siriPreferences, system.macOSMajorVersion, desktopShortcutSet(system));
    this.deps.emit(windowId, BRIDGE, {
      type,
      ...(type === 'init' ? { protocolVersion: 1 } : {}),
      rows: HOTKEY_ROW_CATALOG.map((row) => ({ id: row.id, title: row.title, subtitle: row.subtitle, binding: bindingPayload(effective[row.id]) })),
      enableMonitoringAtStartup: this.enableMonitoringAtStartup,
      systemConflicts: conflicts.map(systemConflictPayload),
    });
  }

  private startCapture(windowId: string, id: string): void {
    if (!HOTKEY_ROW_CATALOG.some((row) => row.id === id) || Object.keys(this.bindings).length === 0) {
      this.deps.emit(windowId, BRIDGE, { type: 'captureCanceled', id });
      return;
    }
    this.deps.recorder.start(
      windowId,
      (display) => this.deps.emit(windowId, BRIDGE, { type: 'captured', id, binding: bindingPayload(parseDisplayString(display, true)) }),
      () => this.deps.emit(windowId, BRIDGE, { type: 'captureCanceled', id }),
    );
  }

  private async saveBinding(windowId: string, requestId: string, id: string, raw: unknown): Promise<void> {
    const requested = bindingFromPage(raw);
    if (!requested) {
      // eslint-disable-next-line no-console
      console.warn('[BasilDesktop] Malformed Hotkeys intent: saveBinding');
      return;
    }
    const fail = (message: string) => this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'error', message });
    if (!HOTKEY_ROW_CATALOG.some((row) => row.id === id) || Object.keys(this.bindings).length === 0) return fail('Hotkeys have not finished loading.');
    const existing = this.bindings[id];
    if (!existing) return fail('The selected hotkey is unavailable.');
    const updated = { ...this.bindings, [id]: { ...requested, description: existing.description } };
    try {
      await this.deps.api.putJson('/settings/hotkeys', Object.fromEntries(Object.entries(updated).map(([key, value]) => [key, bindingToBackend(value)])));
    } catch {
      return fail('Failed to save hotkey.');
    }
    await this.deps.refreshHotkeys();
    this.bindings = updated;
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'success' });
    await this.sendRows(windowId, 'snapshot');
  }

  private async setMonitoring(windowId: string, requestId: string, enabled: boolean): Promise<void> {
    try {
      const response = await this.deps.api.putJson<{ updated_settings?: Record<string, unknown> }>('/settings/behavior', { enable_monitoring_at_startup: enabled });
      this.enableMonitoringAtStartup = asRecord(response?.updated_settings).enable_monitoring_at_startup !== false;
      await this.deps.refreshHotkeys();
      this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'success' });
    } catch {
      this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'error', message: 'Failed to update monitoring setting.' });
    }
  }
}
