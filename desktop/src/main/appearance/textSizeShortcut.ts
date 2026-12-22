import type { UiAppearanceSettings } from './themeCoordinator';

/** `TextScaleStep.steps`. */
export const TEXT_SCALE_STEPS: readonly number[] = [0.9, 1.0, 1.1, 1.25, 1.4];
export const DEFAULT_TEXT_SCALE = 1.0;
const SAVE_DELAY_MS = 300;

/** `TextScaleStep.snapped`: the offered step nearest to `value`; a tie prefers the smaller step, and a non-finite value means 100%. */
export function snappedTextScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TEXT_SCALE;
  let best = TEXT_SCALE_STEPS[0]!;
  for (const step of TEXT_SCALE_STEPS) {
    const stepDistance = Math.abs(step - value);
    const bestDistance = Math.abs(best - value);
    if (stepDistance < bestDistance || (stepDistance === bestDistance && step < best)) best = step;
  }
  return best;
}

export type TextSizeShortcut = 'larger' | 'smaller' | 'reset';

/** `TextSizeShortcut.target(from:)`. */
export function textSizeTarget(shortcut: TextSizeShortcut, current: number): number {
  const snapped = snappedTextScale(current);
  if (shortcut === 'larger') return TEXT_SCALE_STEPS.find((step) => step > snapped) ?? TEXT_SCALE_STEPS[TEXT_SCALE_STEPS.length - 1]!;
  if (shortcut === 'smaller') return [...TEXT_SCALE_STEPS].reverse().find((step) => step < snapped) ?? TEXT_SCALE_STEPS[0]!;
  return DEFAULT_TEXT_SCALE;
}

export interface TextSizeKeyInput {
  type: string;
  key: string;
  meta: boolean;
  shift: boolean;
  alt: boolean;
  control: boolean;
  isComposing?: boolean;
}

/** `TextSizeShortcut.resolve`: Command must be held and Option and Control never qualify; Shift only for `+` and `_`, which need it on a US layout. */
export function resolveTextSizeShortcut(input: TextSizeKeyInput): TextSizeShortcut | null {
  if (input.type !== 'keyDown' || input.isComposing) return null;
  if (!input.meta || input.alt || input.control) return null;
  switch (input.key) {
    case '=':
    case '+':
      return 'larger';
    case '-':
    case '_':
      return 'smaller';
    case '0':
      return input.shift ? null : 'reset';
    default:
      return null;
  }
}

export interface TextSizeShortcutDeps {
  /** The saved appearance, or null before it has been read from the backend. */
  currentSettings(): UiAppearanceSettings | null;
  /** Applies the settings to every window at once. */
  applySettings(settings: UiAppearanceSettings): void;
  persistSettings(settings: UiAppearanceSettings): Promise<void>;
  /** Moves an unsaved Settings appearance draft instead, when there is one. */
  applyToUnsavedDraft(shortcut: TextSizeShortcut): boolean;
  loadSettings(): Promise<UiAppearanceSettings | null>;
  saveDelayMs?: number;
}

/** Port of `TextSizeShortcutMonitor`: Cmd+=, Cmd+-, and Cmd+0 change the app-wide text size in every Basil window, and a burst of presses saves once. */
export class TextSizeShortcutController {
  private pendingSave: ReturnType<typeof setTimeout> | null = null;
  private queued: TextSizeShortcut[] = [];
  private pendingLoad: Promise<void> | null = null;

  constructor(private readonly deps: TextSizeShortcutDeps) {}

  /** Applies the shortcut and schedules the save; a press made before the settings load is queued and replayed once they do. */
  handle(shortcut: TextSizeShortcut): void {
    const settings = this.deps.currentSettings();
    if (!settings) {
      this.queueUntilSettingsLoad(shortcut);
      return;
    }
    if (this.deps.applyToUnsavedDraft(shortcut)) return;
    const target = textSizeTarget(shortcut, settings.textScale);
    if (target === snappedTextScale(settings.textScale)) return;
    this.deps.applySettings({ ...settings, textScale: target });
    this.scheduleSave();
  }

  waitForPendingLoad(): Promise<void> {
    return this.pendingLoad ?? Promise.resolve();
  }

  private queueUntilSettingsLoad(shortcut: TextSizeShortcut): void {
    this.queued.push(shortcut);
    if (this.pendingLoad) return;
    this.pendingLoad = (async () => {
      const loaded = await this.deps.loadSettings().catch(() => null);
      const queued = this.queued;
      this.queued = [];
      this.pendingLoad = null;
      if (!this.deps.currentSettings() && loaded) this.deps.applySettings(loaded);
      if (!this.deps.currentSettings()) return;
      for (const pending of queued) this.handle(pending);
    })();
  }

  private scheduleSave(): void {
    if (this.pendingSave) clearTimeout(this.pendingSave);
    this.pendingSave = setTimeout(() => {
      this.pendingSave = null;
      const latest = this.deps.currentSettings();
      if (!latest) return;
      this.deps.persistSettings(latest).catch((error: unknown) => {
        console.warn('[BasilDesktop] Failed to save the text size:', error instanceof Error ? error.message : String(error));
      });
    }, this.deps.saveDelayMs ?? SAVE_DELAY_MS);
  }
}
