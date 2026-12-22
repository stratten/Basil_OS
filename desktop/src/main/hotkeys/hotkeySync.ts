/**
 * Translates backend `/settings/hotkeys` bindings into native-helper `hotkeys.configure`
 * payloads and Settings UI HotkeyRowSnapshot arrays.
 */

export interface BackendHotkeyBinding {
  key?: string;
  modifiers?: string[];
  enabled?: boolean;
  is_double_press?: boolean;
  double_press_key?: string | null;
  description?: string | null;
}

export interface UiHotkeyBinding {
  key: string;
  modifiers: string[];
  enabled: boolean;
  isDoublePress: boolean;
  doublePressKey: string | null;
}

export interface HotkeyRowDefinition {
  id: string;
  title: string;
  subtitle: string | null;
}

export interface NativeHelperHotkeyBinding {
  id: string;
  keyCode: number;
  modifiers: string[];
  doublePressModifier?: string;
  doublePressWindowMs?: number;
}

/** Exact 5 rows shown in Settings -> Hotkeys, as the original Swift host listed them. */
export const HOTKEY_ROW_CATALOG: readonly HotkeyRowDefinition[] = [
  { id: 'transcribe_audio', title: 'Transcribe Audio', subtitle: null },
  { id: 'conversation_toggle', title: 'Toggle Conversation', subtitle: null },
  { id: 'assistant_session', title: 'Dill', subtitle: 'Quick Assist' },
  { id: 'agent_task', title: 'Paprika', subtitle: 'Agent' },
  { id: 'home_board_toggle', title: 'Open Basil Home', subtitle: 'Show or hide the Basil Home board' },
];

/** macOS ANSI virtual key codes, the same table the original Swift host used. */
const MAC_VIRTUAL_KEY_CODES: Readonly<Record<string, number>> = {
  A: 0,
  S: 1,
  D: 2,
  F: 3,
  H: 4,
  G: 5,
  Z: 6,
  X: 7,
  C: 8,
  V: 9,
  B: 11,
  Q: 12,
  W: 13,
  E: 14,
  R: 15,
  Y: 16,
  T: 17,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '6': 22,
  '5': 23,
  '9': 25,
  '7': 26,
  '8': 28,
  '0': 29,
  O: 31,
  U: 32,
  I: 34,
  P: 35,
  L: 37,
  J: 38,
  K: 40,
  N: 45,
  M: 46,
  SPACE: 49,
  RETURN: 36,
  ENTER: 36,
  TAB: 48,
  ESCAPE: 53,
  ESC: 53,
  F1: 122,
  F2: 120,
  F3: 99,
  F4: 118,
  F5: 96,
  F6: 97,
  F7: 98,
  F8: 100,
  F9: 101,
  F10: 109,
  F11: 103,
  F12: 111,
  DELETE: 51,
  BACKSPACE: 51,
  UP: 126,
  DOWN: 125,
  LEFT: 123,
  RIGHT: 124,
  '`': 50,
  '-': 27,
  '=': 24,
  '[': 33,
  ']': 30,
  '\\': 42,
  ';': 41,
  "'": 39,
  ',': 43,
  '.': 47,
  '/': 44,
  // The symbols the hotkey recorder writes for these keys.
  '↩': 36,
  '⇥': 48,
  '⌫': 51,
  '⎋': 53,
  '←': 123,
  '→': 124,
  '↓': 125,
  '↑': 126,
};

const MODIFIER_CANONICAL_MAP: Readonly<Record<string, string>> = {
  cmd: 'command',
  command: 'command',
  meta: 'command',
  super: 'command',
  opt: 'option',
  option: 'option',
  alt: 'option',
  ctrl: 'control',
  control: 'control',
  shift: 'shift',
};

export function normalizeModifierName(raw: string): string | null {
  return MODIFIER_CANONICAL_MAP[raw.trim().toLowerCase()] ?? null;
}

export function keyNameToMacKeyCode(key: string): number | null {
  if (key === ' ') return MAC_VIRTUAL_KEY_CODES.SPACE;
  const normalized = key.trim().toUpperCase();
  if (!normalized) return null;
  return MAC_VIRTUAL_KEY_CODES[normalized] ?? null;
}

export function backendHotkeyToUi(raw?: BackendHotkeyBinding | null): UiHotkeyBinding {
  return {
    key: typeof raw?.key === 'string' ? raw.key : '',
    modifiers: Array.isArray(raw?.modifiers)
      ? raw.modifiers.filter((m): m is string => typeof m === 'string')
      : [],
    enabled: Boolean(raw?.enabled),
    isDoublePress: Boolean(raw?.is_double_press),
    doublePressKey: typeof raw?.double_press_key === 'string' ? raw.double_press_key : null,
  };
}

export function uiHotkeyToBackend(
  ui: UiHotkeyBinding,
  description?: string | null,
): BackendHotkeyBinding {
  return {
    key: ui.key,
    modifiers: ui.modifiers,
    enabled: ui.enabled,
    is_double_press: ui.isDoublePress,
    double_press_key: ui.doublePressKey,
    ...(description !== undefined ? { description } : {}),
  };
}

export function convertBackendHotkeysToHelperBindings(
  hotkeys: Record<string, BackendHotkeyBinding>,
): NativeHelperHotkeyBinding[] {
  const result: NativeHelperHotkeyBinding[] = [];

  for (const [id, binding] of Object.entries(hotkeys)) {
    if (!binding || !binding.enabled) continue;

    if (binding.is_double_press && binding.double_press_key) {
      const mod = normalizeModifierName(binding.double_press_key);
      if (mod) {
        result.push({
          id,
          keyCode: -1,
          modifiers: [],
          doublePressModifier: mod,
          doublePressWindowMs: 350,
        });
      }
      continue;
    }

    const keyCode = binding.key ? keyNameToMacKeyCode(binding.key) : null;
    if (keyCode === null) continue;
    const modifiers = (binding.modifiers ?? [])
      .map(normalizeModifierName)
      .filter((m): m is string => m !== null);

    result.push({
      id,
      keyCode,
      modifiers,
    });
  }

  return result;
}
