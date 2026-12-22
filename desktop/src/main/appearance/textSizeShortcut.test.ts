import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UI_APPEARANCE_SETTINGS, type UiAppearanceSettings } from './themeCoordinator';
import { resolveTextSizeShortcut, snappedTextScale, TextSizeShortcutController, textSizeTarget } from './textSizeShortcut';

const key = (overrides: Partial<Parameters<typeof resolveTextSizeShortcut>[0]>) => ({
  type: 'keyDown',
  key: '=',
  meta: true,
  shift: false,
  alt: false,
  control: false,
  isComposing: false,
  ...overrides,
});

describe('text size steps', () => {
  it('snaps to the nearest step, preferring the smaller on a tie', () => {
    expect(snappedTextScale(1.05)).toBe(1.0);
    expect(snappedTextScale(1.3)).toBe(1.25);
    expect(snappedTextScale(Number.NaN)).toBe(1.0);
    expect(snappedTextScale(5)).toBe(1.4);
  });

  it('moves one step and stops at the ends', () => {
    expect(textSizeTarget('larger', 1.0)).toBe(1.1);
    expect(textSizeTarget('larger', 1.4)).toBe(1.4);
    expect(textSizeTarget('smaller', 1.1)).toBe(1.0);
    expect(textSizeTarget('smaller', 0.9)).toBe(0.9);
    expect(textSizeTarget('reset', 1.25)).toBe(1.0);
  });
});

describe('resolveTextSizeShortcut', () => {
  it('needs Command and rejects Option, Control, composition, and key up', () => {
    expect(resolveTextSizeShortcut(key({}))).toBe('larger');
    expect(resolveTextSizeShortcut(key({ key: '+', shift: true }))).toBe('larger');
    expect(resolveTextSizeShortcut(key({ key: '_', shift: true }))).toBe('smaller');
    expect(resolveTextSizeShortcut(key({ key: '0' }))).toBe('reset');
    expect(resolveTextSizeShortcut(key({ key: '0', shift: true }))).toBeNull();
    expect(resolveTextSizeShortcut(key({ meta: false }))).toBeNull();
    expect(resolveTextSizeShortcut(key({ alt: true }))).toBeNull();
    expect(resolveTextSizeShortcut(key({ control: true }))).toBeNull();
    expect(resolveTextSizeShortcut(key({ isComposing: true }))).toBeNull();
    expect(resolveTextSizeShortcut(key({ type: 'keyUp' }))).toBeNull();
    expect(resolveTextSizeShortcut(key({ key: 'a' }))).toBeNull();
  });
});

describe('TextSizeShortcutController', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function harness(initial: UiAppearanceSettings | null, draft = false) {
    let saved = initial;
    const persisted: number[] = [];
    const controller = new TextSizeShortcutController({
      currentSettings: () => saved,
      applySettings: (settings) => {
        saved = settings;
      },
      persistSettings: async (settings) => {
        persisted.push(settings.textScale);
      },
      applyToUnsavedDraft: () => draft,
      loadSettings: async () => ({ ...DEFAULT_UI_APPEARANCE_SETTINGS, textScale: 1.1 }),
    });
    return { controller, persisted, saved: () => saved };
  }

  it('applies every press at once and saves a burst once', async () => {
    const h = harness({ ...DEFAULT_UI_APPEARANCE_SETTINGS });
    h.controller.handle('larger');
    h.controller.handle('larger');
    expect(h.saved()?.textScale).toBe(1.25);
    expect(h.persisted).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.persisted).toEqual([1.25]);
  });

  it('does nothing at the end of the range', async () => {
    const h = harness({ ...DEFAULT_UI_APPEARANCE_SETTINGS, textScale: 1.4 });
    h.controller.handle('larger');
    await vi.advanceTimersByTimeAsync(300);
    expect(h.persisted).toEqual([]);
  });

  it('leaves the saved settings alone while a draft takes the press', async () => {
    const h = harness({ ...DEFAULT_UI_APPEARANCE_SETTINGS }, true);
    h.controller.handle('smaller');
    await vi.advanceTimersByTimeAsync(300);
    expect(h.saved()?.textScale).toBe(1.0);
    expect(h.persisted).toEqual([]);
  });

  it('replays presses made before the settings loaded', async () => {
    const h = harness(null);
    h.controller.handle('larger');
    await h.controller.waitForPendingLoad();
    expect(h.saved()?.textScale).toBe(1.25);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.persisted).toEqual([1.25]);
  });
});
