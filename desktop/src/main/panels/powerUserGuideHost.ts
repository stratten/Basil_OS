import type { BackendApiClient } from '../backend/backendApiClient';
import type { BackendHotkeyBinding } from '../hotkeys/hotkeySync';
import { hotkeyDisplayString } from '../transcription/transcriptionText';
import type { WindowManager } from '../windows/windowManager';

const WINDOW_KIND = 'powerUserGuide';
const PANEL_GLOBAL = 'window.basilPowerUserGuidePanel';
const PROTOCOL_VERSION = 1;
const INIT_RETRIES = 5;
const INIT_RETRY_INTERVAL_MS = 350;

/** `PowerUserGuideHotkeys.entries`: the guide's id for each binding and the id `/settings/hotkeys` stores it under. */
const GUIDE_HOTKEYS: ReadonlyArray<{ guideId: string; settingsId: string }> = [
  { guideId: 'transcription', settingsId: 'transcribe_audio' },
  { guideId: 'assistantSession', settingsId: 'assistant_session' },
  { guideId: 'agentTask', settingsId: 'agent_task' },
  { guideId: 'conversation', settingsId: 'conversation_toggle' },
];

/** `PowerUserGuideHotkeys.payload(settingsBindings:)`. A binding Swift could not decode (no key, flag, or modifier list) is left out, as its strict decode drops the whole response. */
export function guideHotkeysPayload(bindings: Record<string, BackendHotkeyBinding> | null | undefined): Record<string, unknown> | null {
  if (!bindings) return null;
  const result: Record<string, unknown> = {};
  for (const entry of GUIDE_HOTKEYS) {
    const binding = bindings[entry.settingsId];
    if (!binding || typeof binding.key !== 'string' || typeof binding.enabled !== 'boolean' || !Array.isArray(binding.modifiers)) continue;
    const isDoublePress = binding.is_double_press === true;
    result[entry.guideId] = {
      display: hotkeyDisplayString(binding),
      enabled: binding.enabled,
      isDoublePress,
      ...(typeof binding.double_press_key === 'string' ? { doublePressKey: binding.double_press_key } : {}),
    };
  }
  return result;
}

export interface PowerUserGuideHostDeps {
  windowManager: WindowManager;
  api: Pick<BackendApiClient, 'getJson'>;
  /** The bindings the hotkey service already holds, keyed as `/settings/hotkeys` keys them. */
  currentBindings: () => Record<string, BackendHotkeyBinding>;
  getTheme: () => unknown;
  getFonts: () => unknown;
}

/** Port of `PowerUserGuideWindowController` and `PowerUserGuidePanelWebView`. */
export class PowerUserGuideHost {
  private hotkeys: Record<string, unknown> = {};
  private rendererReady = false;
  private initGeneration = 0;

  constructor(private readonly deps: PowerUserGuideHostDeps) {
    deps.windowManager.onPresentationClosed((windowId) => {
      if (windowId === WINDOW_KIND) this.cleanup();
    });
  }

  private get isOpen(): boolean {
    const record = this.deps.windowManager.getRecord(WINDOW_KIND);
    return Boolean(record && !record.browserWindow.isDestroyed());
  }

  /** `show()`: an open guide comes forward; a new one opens centered with the hotkey service's bindings, then refreshes them from the backend. */
  show(): void {
    if (this.isOpen) {
      this.deps.windowManager.openOrFocus(WINDOW_KIND);
      return;
    }
    this.cleanup();
    this.hotkeys = guideHotkeysPayload(this.deps.currentBindings()) ?? {};
    const record = this.deps.windowManager.openOrFocus(WINDOW_KIND);
    record.browserWindow.setTitle("Basil's Capabilities");
    record.browserWindow.webContents.once('did-fail-load', () => this.dismiss());
    void this.hotkeysMayHaveChanged();
  }

  dismiss(): void {
    if (this.isOpen) this.deps.windowManager.applyVerb(WINDOW_KIND, 'close');
    this.cleanup();
  }

  handleMessage(body: Record<string, unknown>): void {
    if (body.protocolVersion !== PROTOCOL_VERSION) return;
    if (body.type === 'rendererReady') {
      if (this.rendererReady) return;
      this.rendererReady = true;
      this.sendInitWithRetries();
    } else if (body.type === 'dismiss') {
      this.dismiss();
    }
  }

  refreshAppearance(): void {
    if (this.isOpen) this.call('onThemeChanged', this.deps.getTheme(), this.deps.getFonts());
  }

  /** `hotkeysMayHaveChanged`: reads the saved bindings, which stay correct while global monitoring is off. */
  async hotkeysMayHaveChanged(): Promise<void> {
    if (!this.isOpen) return;
    let payload: Record<string, unknown> | null = null;
    try {
      const response = await this.deps.api.getJson<{ settings?: Record<string, BackendHotkeyBinding> }>('/settings/hotkeys');
      payload = guideHotkeysPayload(response?.settings);
    } catch {
      payload = null;
    }
    if (!payload || !this.isOpen) return;
    this.hotkeys = payload;
    this.call('onHotkeysChanged', { hotkeys: payload });
  }

  /** `sendInitWhenReady`: the page may register its handler after the first call, so the init is repeated a few times. */
  private sendInitWithRetries(): void {
    const generation = ++this.initGeneration;
    const attempt = (remaining: number) => {
      if (generation !== this.initGeneration || !this.isOpen) return;
      this.call('onInit', { theme: this.deps.getTheme(), fonts: this.deps.getFonts(), hotkeys: this.hotkeys });
      if (remaining > 0) setTimeout(() => attempt(remaining - 1), INIT_RETRY_INTERVAL_MS);
    };
    attempt(INIT_RETRIES);
  }

  private call(method: string, ...args: unknown[]): void {
    this.deps.windowManager.callWindowGlobal(WINDOW_KIND, `${PANEL_GLOBAL}.${method}`, args);
  }

  private cleanup(): void {
    this.rendererReady = false;
    this.initGeneration += 1;
  }
}
