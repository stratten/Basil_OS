import type { BackendApiClient } from '../backend/backendApiClient';
import { convertBackendHotkeysToHelperBindings, type BackendHotkeyBinding, type NativeHelperHotkeyBinding } from '../hotkeys/hotkeySync';
import type { BasilTrayController } from '../tray/trayController';
import type { TrayStateMachine } from '../tray/trayManager';

/** `cancel_recording`: Escape, with no modifiers, while a recording runs. */
const CANCEL_RECORDING_BINDING: NativeHelperHotkeyBinding = { id: 'cancel_recording', keyCode: 53, modifiers: [] };

type HotkeyConfigureResult = { registered?: string[]; conflicts?: Array<{ bindingId: string; conflictsWith: string }>; tapActive?: boolean } | undefined;

export interface HelperHotkeySyncDeps {
  api: BackendApiClient;
  trayController: BasilTrayController;
  trayState: TrayStateMachine;
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Called after each successful sync, so pages that show hotkeys can refresh. */
  synchronized: () => void;
  /** A fixture validation session starts with hotkeys off whatever "Enable at startup" says; the menu toggle still turns them on. */
  ignoresEnableAtStartup?: boolean;
}

/** Port of `HotkeyService`'s registration side: the saved bindings, the session on/off switch, suspension while recording a hotkey, and Escape while a recording runs. */
export class HelperHotkeySync {
  private backendHotkeys: Record<string, BackendHotkeyBinding> = {};
  private helperBindings: NativeHelperHotkeyBinding[] = [];
  private cancelRecordingHotkeyActive = false;
  /** Whether hotkeys are on this session; seeded once from "Enable at startup", then changed only by the menu toggle. */
  private sessionEnabled: boolean | null = null;
  /** True while a hotkey is being recorded, when Basil's own hotkeys are held off as `HotkeyService.suspendListeners` does. */
  private suspended = false;
  private readonly cancelRecordingSources = new Set<string>();
  private activeCount = 0;

  constructor(private readonly deps: HelperHotkeySyncDeps) {}

  get bindings(): Record<string, BackendHotkeyBinding> {
    return this.backendHotkeys;
  }

  binding(bindingId: string): BackendHotkeyBinding | null {
    return this.backendHotkeys[bindingId] ?? null;
  }

  get activeHotkeysCount(): number {
    return this.activeCount;
  }

  async sync(): Promise<void> {
    try {
      const [hotkeysRes, behaviorRes] = await Promise.all([
        this.deps.api.getJson<{ settings?: Record<string, BackendHotkeyBinding> }>('/settings/hotkeys'),
        this.deps.api.getJson<{ settings?: Record<string, unknown> }>('/settings/behavior').catch(() => null),
      ]);
      if (this.sessionEnabled === null && this.deps.ignoresEnableAtStartup) {
        this.sessionEnabled = false;
      } else if (this.sessionEnabled === null && typeof behaviorRes?.settings?.enable_monitoring_at_startup === 'boolean') {
        this.sessionEnabled = behaviorRes.settings.enable_monitoring_at_startup;
      }
      const enabled = this.sessionEnabled ?? this.deps.trayController.getFlags().hotkeysEnabled;
      this.backendHotkeys = hotkeysRes?.settings ?? {};
      this.helperBindings = enabled && hotkeysRes?.settings ? convertBackendHotkeysToHelperBindings(hotkeysRes.settings) : [];
      const result = await this.configure();
      this.deps.trayController.updateFlags({ hotkeysEnabled: enabled });
      this.deps.trayState.update({ top: enabled ? 'G' : 'N' });
      // eslint-disable-next-line no-console
      console.info(
        `[BasilDesktop] Hotkey monitor synchronized: enabled=${enabled}, requested=${this.helperBindings.length}, registered=${this.activeCount}, tapActive=${result?.tapActive === true}, conflicts=${JSON.stringify(result?.conflicts ?? [])}`,
      );
      this.deps.synchronized();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[BasilDesktop] Failed to sync hotkeys to native helper:', err instanceof Error ? err.message : String(err));
    }
  }

  /** `HotkeyService.toggleHotkeys`: turns monitoring on or off for this session only; "Enable at startup" is a separate saved setting. */
  async setEnabled(enabled: boolean): Promise<void> {
    this.sessionEnabled = enabled;
    this.deps.trayController.updateFlags({ hotkeysEnabled: enabled });
    this.deps.trayState.update({ top: enabled ? 'G' : 'N' });
    await this.sync();
  }

  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    void this.configure().catch(() => undefined);
  }

  /** `HotkeyService` registers Escape only while some recording is active (transcription, Paprika capture, a follow-up), so Escape reaches other apps the rest of the time. */
  setCancelRecordingSourceActive(source: string, active: boolean): void {
    if (active) this.cancelRecordingSources.add(source);
    else this.cancelRecordingSources.delete(source);
    const next = this.cancelRecordingSources.size > 0;
    if (this.cancelRecordingHotkeyActive === next) return;
    this.cancelRecordingHotkeyActive = next;
    void this.configure().catch(() => {});
  }

  private async configure(): Promise<HotkeyConfigureResult> {
    const active = this.suspended ? [] : this.helperBindings;
    const bindings = this.cancelRecordingHotkeyActive && active.length > 0 ? [...active, CANCEL_RECORDING_BINDING] : active;
    const result = (await this.deps.forwardToNativeHelper('hotkeys.configure', { bindings })) as HotkeyConfigureResult;
    this.activeCount = (result?.registered ?? []).filter((id) => id !== CANCEL_RECORDING_BINDING.id).length;
    return result;
  }
}
