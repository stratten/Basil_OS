import { doublePressDisplay, joinHotkeyDisplay, keyDisplay, modifierDisplay } from './hotkeyDisplayText';
import type { BackendHotkeyBinding, HotkeyRowDefinition } from './hotkeySync';

/** Port of `HotkeyBinding`: the backend's binding with its description carried through every save. */
export interface HotkeyBinding {
  key: string;
  enabled: boolean;
  modifiers: string[];
  description: string;
  isDoublePress: boolean;
  doublePressKey: string | null;
}

export type ModifierKey = 'option' | 'command' | 'control' | 'shift';

/** `ModifierKey.from`. */
export function modifierKeyFrom(value: string): ModifierKey | null {
  switch (value.toLowerCase()) {
    case 'option':
    case 'alt':
      return 'option';
    case 'command':
    case 'cmd':
      return 'command';
    case 'control':
    case 'ctrl':
      return 'control';
    case 'shift':
      return 'shift';
    default:
      return null;
  }
}

export function binding(key: string, modifiers: string[], extra: Partial<HotkeyBinding> = {}): HotkeyBinding {
  return { key, enabled: true, modifiers, description: '', isDoublePress: false, doublePressKey: null, ...extra };
}

export function doublePress(modifier: string): HotkeyBinding {
  return binding('', [], { isDoublePress: true, doublePressKey: modifier });
}

/** `HotkeyBinding.displayString`: "⌥␣" or "⌘⌘" on macOS, "Alt+Space" or "Ctrl Ctrl" elsewhere. */
export function displayString(value: HotkeyBinding, platform: NodeJS.Platform = process.platform): string {
  if (value.isDoublePress && value.doublePressKey) return doublePressDisplay(value.doublePressKey, platform);
  const parts = value.modifiers.map((modifier) => modifierDisplay(modifier, platform));
  parts.push(keyDisplay(value.key, platform));
  return joinHotkeyDisplay(parts, platform);
}

const MODIFIER_SYMBOLS: ReadonlyArray<[string, string]> = [
  ['⌘', 'command'],
  ['⌃', 'control'],
  ['⌥', 'option'],
  ['⇧', 'shift'],
];

/** `HotkeyBindingParser.parse`: the recorder's display string ("⌥F8", "⌘+⌘") as a binding. */
export function parseDisplayString(display: string, enabled: boolean): HotkeyBinding {
  for (const [symbol, name] of MODIFIER_SYMBOLS) {
    if (display === `${symbol}+${symbol}`) return { ...doublePress(name), enabled };
  }
  const modifiers: string[] = [];
  let key = display;
  for (;;) {
    const match = MODIFIER_SYMBOLS.find(([symbol]) => key.startsWith(symbol));
    if (!match) break;
    modifiers.push(match[1]);
    key = key.slice(match[0].length);
  }
  return { ...binding(key, modifiers), enabled };
}

/** `HotkeyRowCatalog.defaultBinding(for:)`. On Linux the agent-task default is Alt+Shift+Space, because GNOME (window menu) and KDE (KRunner) already own Alt+Space; the backend preference model makes the same choice. */
export function defaultBinding(id: string, platform: string = process.platform): HotkeyBinding {
  switch (id) {
    case 'transcribe_audio':
      return doublePress('command');
    case 'conversation_toggle':
      return binding('F8', []);
    case 'assistant_session':
      return doublePress('option');
    case 'agent_task':
      return binding('Space', platform === 'linux' ? ['option', 'shift'] : ['option']);
    case 'home_board_toggle':
      return binding('B', ['control', 'option']);
    default:
      return { ...binding('', []), enabled: false };
  }
}

/** `HotkeyKeyCodes`: only the keys a macOS shortcut can be compared against. */
const CONFLICT_KEY_CODES: Readonly<Record<string, number>> = {
  A: 0, S: 1, D: 2, F: 3, H: 4, G: 5, Z: 6, X: 7, C: 8, V: 9,
  B: 11, Q: 12, W: 13, E: 14, R: 15, Y: 16, T: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '9': 25, '7': 26, '8': 28, '0': 29,
  O: 31, U: 32, I: 34, P: 35, L: 37, J: 38, K: 40, N: 45, M: 46,
  SPACE: 49,
  F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97,
  F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111,
};

export function conflictKeyCode(key: string): number | null {
  return CONFLICT_KEY_CODES[key.trim().toUpperCase()] ?? null;
}

export function isFunctionKey(key: string): boolean {
  return /^F([1-9]|1[0-2])$/.test(key.trim().toUpperCase());
}

export function bindingFromBackend(raw: BackendHotkeyBinding | null | undefined): HotkeyBinding {
  return {
    key: typeof raw?.key === 'string' ? raw.key : '',
    enabled: Boolean(raw?.enabled),
    modifiers: Array.isArray(raw?.modifiers) ? raw.modifiers.filter((m): m is string => typeof m === 'string') : [],
    description: typeof raw?.description === 'string' ? raw.description : '',
    isDoublePress: Boolean(raw?.is_double_press),
    doublePressKey: typeof raw?.double_press_key === 'string' ? raw.double_press_key : null,
  };
}

export function bindingToBackend(value: HotkeyBinding): BackendHotkeyBinding {
  return {
    key: value.key,
    enabled: value.enabled,
    modifiers: value.modifiers,
    description: value.description,
    is_double_press: value.isDoublePress,
    double_press_key: value.doublePressKey,
  };
}

/** `HotkeySettingsBindingPayload(raw:)`: the page's binding, or null when a required field is missing. */
export function bindingFromPage(raw: unknown): Omit<HotkeyBinding, 'description'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.key !== 'string' || typeof record.enabled !== 'boolean' || !Array.isArray(record.modifiers) || !record.modifiers.every((m) => typeof m === 'string')) return null;
  return {
    key: record.key,
    enabled: record.enabled,
    modifiers: record.modifiers as string[],
    isDoublePress: record.isDoublePress === true,
    doublePressKey: typeof record.doublePressKey === 'string' ? record.doublePressKey : null,
  };
}

/** The binding as both web pages receive it. */
export function bindingPayload(value: HotkeyBinding): Record<string, unknown> {
  return { key: value.key, enabled: value.enabled, modifiers: value.modifiers, isDoublePress: value.isDoublePress, doublePressKey: value.doublePressKey };
}

export type { HotkeyRowDefinition };
