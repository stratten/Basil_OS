import { desktopShortcutConflicts, desktopShortcutSet, type DesktopShortcutSet } from './desktopShortcutConflicts';
import { binding, bindingPayload, conflictKeyCode, defaultBinding, displayString, doublePress, isFunctionKey, modifierKeyFrom, type HotkeyBinding, type HotkeyRowDefinition } from './hotkeyModel';

export type ConflictCertainty = 'exact' | 'possible';
export type HotkeyConflictKind = 'mac_shortcut' | 'desktop_shortcut' | 'media_key' | 'basil_duplicate';

export interface SystemShortcutConflict {
  hotkeyId: string;
  source: string;
  certainty: ConflictCertainty;
  message: string;
  /** Set by detectors that are not macOS shortcut checks; `hotkeyConflicts` fills in `mac_shortcut` when it is absent. */
  kind?: HotkeyConflictKind;
}

/** One shortcut the desktop has bound, as the Linux helper reports it: a readable `source` such as `activate-window-menu` and a GTK `accelerator` such as `<Alt>space`. */
export interface DesktopShortcut {
  source: string;
  accelerator: string;
}

export interface HotkeyConflict extends SystemShortcutConflict {
  kind: HotkeyConflictKind;
}

/** `HotkeySystemState`: the macOS preferences the checks read, as the helper returns them. */
export interface HotkeySystemState {
  symbolicHotKeys: Record<string, unknown> | null;
  siriPreferences: Record<string, unknown> | null;
  functionKeysAreStandard: boolean;
  macOSMajorVersion: number;
  /** The desktop's name and its bound shortcuts. Absent on macOS, and absent on Linux when the desktop's settings could not be read, which is different from an empty list. */
  desktop?: string | null;
  desktopShortcuts?: readonly DesktopShortcut[] | null;
}

const SPACE_KEY_CODE = 49;
const MODIFIER_BITS: Readonly<Record<string, number>> = { shift: 131_072, control: 262_144, option: 524_288, command: 1_048_576 };
const MODIFIER_MASK = Object.values(MODIFIER_BITS).reduce((a, b) => a | b, 0);
const DICTATION_ID = '164';
const DICTATION_SOURCE = 'the macOS Dictation shortcut';
const SYMBOLIC_SPACE_SOURCES: ReadonlyArray<[string, string]> = [
  ['164', DICTATION_SOURCE],
  ['60', 'the macOS input source shortcut'],
  ['61', 'the macOS input source shortcut'],
  ['64', 'Spotlight'],
  ['65', 'Spotlight'],
];
const SIRI_KEYS = ['KeyboardShortcutSAE', 'KeyboardShortcutPreSAE'];
const ASSISTANT_ENABLED_KEY = 'AssistantEnabled';

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const intValue = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : typeof value === 'boolean' ? Number(value) : null);
const isEnabled = (value: unknown): boolean => value === true || (typeof value === 'number' && value !== 0);
const isSpace = (key: string) => key.toLowerCase() === 'space';

function parameters(entry: Record<string, unknown>): unknown[] | null {
  const params = record(entry.value)?.parameters;
  return Array.isArray(params) ? params : null;
}

export function bindingMask(value: HotkeyBinding): number | null {
  let mask = 0;
  for (const modifier of value.modifiers) {
    const lower = modifier.toLowerCase();
    const name = lower === 'alt' ? 'option' : lower === 'cmd' ? 'command' : lower === 'ctrl' ? 'control' : lower;
    const bit = MODIFIER_BITS[name];
    if (bit === undefined) return null;
    mask |= bit;
  }
  return mask;
}

function doublePressMask(value: HotkeyBinding): number | null {
  const key = value.doublePressKey ? modifierKeyFrom(value.doublePressKey) : null;
  return key ? MODIFIER_BITS[key] : null;
}

function dictationUsesModifier(mask: number, symbolic: Record<string, unknown> | null): boolean {
  const entry = record(symbolic?.[DICTATION_ID]);
  if (!entry || !isEnabled(entry.enabled)) return false;
  const value = record(entry.value);
  const params = parameters(entry);
  if (value?.type !== 'modifier' || !params?.length) return false;
  const stored = intValue(params[0]);
  return stored !== null && (stored & MODIFIER_MASK) === mask;
}

function enabledSiriShortcut(preferences: Record<string, unknown> | null): Record<string, unknown> | null {
  for (const key of SIRI_KEYS) {
    const entry = record(preferences?.[key]);
    if (entry && isEnabled(entry.enabled)) return entry;
  }
  return null;
}

function standardSpaceMask(entry: Record<string, unknown>): number | null {
  const value = record(entry.value);
  const params = parameters(entry);
  if (value?.type !== 'standard' || !params || params.length < 3 || intValue(params[1]) !== SPACE_KEY_CODE) return null;
  const mask = intValue(params[2]);
  return mask === null ? null : mask & MODIFIER_MASK;
}

const usesDoubledCommand = (value: HotkeyBinding) => value.isDoublePress && value.doublePressKey?.toLowerCase() === 'command';

function siriShortcutIsOnByDefault(preferences: Record<string, unknown> | null, macOSMajorVersion: number): boolean {
  if (macOSMajorVersion < 15 || macOSMajorVersion > 26) return false;
  const assistantEnabled = preferences?.[ASSISTANT_ENABLED_KEY];
  if ((typeof assistantEnabled === 'boolean' || typeof assistantEnabled === 'number') && !assistantEnabled) return false;
  return !SIRI_KEYS.some((key) => preferences?.[key] !== undefined);
}

function usesKeysSiriCanUse(value: HotkeyBinding): boolean {
  if (value.isDoublePress) return usesDoubledCommand(value);
  if (!isSpace(value.key)) return false;
  const modifiers = new Set(value.modifiers.map((m) => m.toLowerCase()));
  return modifiers.size === 1 && (modifiers.has('command') || modifiers.has('option'));
}

/** `SystemShortcutConflictDetector.conflicts`. */
export function systemShortcutConflicts(bindings: Record<string, HotkeyBinding>, rows: readonly HotkeyRowDefinition[], symbolic: Record<string, unknown> | null, siri: Record<string, unknown> | null, macOSMajorVersion: number, desktop?: DesktopShortcutSet | null): SystemShortcutConflict[] {
  const found: SystemShortcutConflict[] = [];
  for (const row of rows) {
    const current = bindings[row.id];
    if (!current?.enabled) continue;
    found.push(...desktopShortcutConflicts(row.id, row.title, current, desktop));
    const name = `${row.title} (${displayString(current)})`;
    const mask = bindingMask(current);
    if (!current.isDoublePress && mask !== null && isSpace(current.key)) {
      for (const [identifier, source] of [...SYMBOLIC_SPACE_SOURCES].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const entry = record(symbolic?.[identifier]);
        const params = entry && isEnabled(entry.enabled) ? parameters(entry) : null;
        if (!params || params.length < 3 || intValue(params[1]) !== SPACE_KEY_CODE) continue;
        const systemMask = intValue(params[2]);
        if (systemMask === null || (systemMask & MODIFIER_MASK) !== mask) continue;
        found.push({ hotkeyId: row.id, source, certainty: 'exact', message: `${name} is also used by ${source}. Choose another shortcut for it here, or change the macOS shortcut in System Settings, Keyboard, Keyboard Shortcuts.` });
      }
    }
    const pressMask = current.isDoublePress ? doublePressMask(current) : null;
    if (pressMask !== null && dictationUsesModifier(pressMask, symbolic)) {
      found.push({ hotkeyId: row.id, source: DICTATION_SOURCE, certainty: 'possible', message: `${name} uses the same modifier key as the macOS Dictation shortcut, which is turned on. If Dictation starts when you use this hotkey, choose another shortcut for it here, or change the Dictation shortcut in System Settings, Keyboard, Dictation.` });
    }
    const siriEntry = enabledSiriShortcut(siri);
    if (siriEntry) {
      const siriMask = standardSpaceMask(siriEntry);
      if (siriMask !== null) {
        if (!current.isDoublePress && isSpace(current.key) && mask === siriMask) {
          found.push({ hotkeyId: row.id, source: 'Siri', certainty: 'exact', message: `${name} is also Siri's keyboard shortcut. Choose another shortcut for it here, or change Siri's shortcut in System Settings, Siri.` });
        }
      } else if (usesKeysSiriCanUse(current)) {
        found.push({ hotkeyId: row.id, source: 'Siri', certainty: 'possible', message: `Siri's keyboard shortcut is turned on, and ${name} uses keys that Siri's shortcut options can also use. If this hotkey also opens Siri, choose another shortcut for it here, or change Siri's shortcut in System Settings, Siri.` });
      }
    } else if (usesDoubledCommand(current) && siriShortcutIsOnByDefault(siri, macOSMajorVersion)) {
      found.push({ hotkeyId: row.id, source: 'Siri', certainty: 'possible', message: `Siri's keyboard shortcut is on by default on this version of macOS, and its default is pressing Command twice, which is also ${name}. If Siri opens when you use this hotkey, choose another shortcut for it here, or change Siri's shortcut in System Settings, Apple Intelligence & Siri.` });
    }
  }
  return found;
}

const SCREENSHOT = 'the macOS screenshot shortcut';
const MAC_SHORTCUT_NAMES: Readonly<Record<string, string>> = {
  '27': 'the macOS shortcut that moves focus to the next window',
  '28': SCREENSHOT,
  '29': SCREENSHOT,
  '30': SCREENSHOT,
  '31': SCREENSHOT,
  '32': 'the macOS shortcut for Mission Control',
  '33': 'the macOS shortcut for Application windows',
  '36': 'the macOS shortcut for Show Desktop',
  '52': 'the macOS shortcut that turns Dock hiding on or off',
  '79': 'the macOS shortcut that moves left a space',
  '81': 'the macOS shortcut that moves right a space',
  '164': DICTATION_SOURCE,
};

function macShortcutName(identifier: string): string {
  const number = Number(identifier);
  if (Number.isInteger(number) && number >= 118 && number <= 126) return `the macOS shortcut that switches to Desktop ${number - 117}`;
  return MAC_SHORTCUT_NAMES[identifier] ?? 'a macOS keyboard shortcut';
}

const normalizedModifiers = (value: HotkeyBinding) => new Set(value.modifiers.map(modifierKeyFrom).filter((m): m is NonNullable<typeof m> => m !== null));

/** `HotkeyConflictEvaluator.collides`. */
export function collides(first: HotkeyBinding, second: HotkeyBinding): boolean {
  if (!first.enabled || !second.enabled) return false;
  if (first.isDoublePress || second.isDoublePress) {
    if (!first.isDoublePress || !second.isDoublePress) return false;
    const a = first.doublePressKey ? modifierKeyFrom(first.doublePressKey) : null;
    const b = second.doublePressKey ? modifierKeyFrom(second.doublePressKey) : null;
    return a !== null && a === b;
  }
  if (!first.key || first.key.toLowerCase() !== second.key.toLowerCase()) return false;
  const a = normalizedModifiers(first);
  const b = normalizedModifiers(second);
  return a.size === b.size && [...a].every((m) => b.has(m));
}

function duplicateConflictWith(row: HotkeyRowDefinition, value: HotkeyBinding, otherId: string, rows: readonly HotkeyRowDefinition[]): HotkeyConflict {
  const otherTitle = rows.find((r) => r.id === otherId)?.title ?? 'another Basil shortcut';
  return { hotkeyId: row.id, kind: 'basil_duplicate', source: otherTitle, certainty: 'exact', message: `${row.title} (${displayString(value)}) uses the same keys as ${otherTitle}. Only one of them can use these keys, so choose another shortcut for this one.` };
}

/** `HotkeyConflictEvaluator.conflicts(bindings:rows:system:)`, in row order. */
export function hotkeyConflicts(bindings: Record<string, HotkeyBinding>, rows: readonly HotkeyRowDefinition[], system: HotkeySystemState): HotkeyConflict[] {
  const found: HotkeyConflict[] = systemShortcutConflicts(bindings, rows, system.symbolicHotKeys, system.siriPreferences, system.macOSMajorVersion, desktopShortcutSet(system)).map((c) => ({ ...c, kind: c.kind ?? ('mac_shortcut' as const) }));
  const shownIds = rows.map((r) => r.id);
  const priority = [...Object.keys(bindings).filter((id) => !shownIds.includes(id)).sort(), ...shownIds];
  for (const row of rows) {
    const current = bindings[row.id];
    if (!current?.enabled) continue;
    const name = `${row.title} (${displayString(current)})`;
    const keyCode = conflictKeyCode(current.key);
    const mask = bindingMask(current);
    if (!current.isDoublePress && !isSpace(current.key) && keyCode !== null && mask !== null && system.symbolicHotKeys) {
      for (const identifier of Object.keys(system.symbolicHotKeys).sort()) {
        const entry = record(system.symbolicHotKeys[identifier]);
        const params = entry && isEnabled(entry.enabled) ? parameters(entry) : null;
        if (!params || params.length < 3 || intValue(params[1]) !== keyCode) continue;
        const systemMask = intValue(params[2]);
        if (systemMask === null || (systemMask & MODIFIER_MASK) !== mask) continue;
        const source = macShortcutName(identifier);
        found.push({ hotkeyId: row.id, kind: 'mac_shortcut', source, certainty: 'exact', message: `${name} is also used by ${source}. Choose another shortcut for it here, or change the macOS shortcut in System Settings, Keyboard, Keyboard Shortcuts.` });
      }
    }
    if (!system.functionKeysAreStandard && !current.isDoublePress && isFunctionKey(current.key)) {
      found.push({ hotkeyId: row.id, kind: 'media_key', source: "this Mac's media keys", certainty: 'possible', message: `On this Mac, ${current.key.toUpperCase()} works as a media key (volume, brightness or playback) unless you hold fn, so ${name} will not fire on its own. If your keyboard sends F-keys as ordinary keys, you can keep it.` });
    }
    const position = priority.indexOf(row.id);
    const otherId = priority.slice(0, position).find((id) => bindings[id] && collides(current, bindings[id]));
    if (otherId) found.push(duplicateConflictWith(row, current, otherId, rows));
  }
  const order = new Map(rows.map((r, i) => [r.id, i]));
  return found
    .map((conflict, offset) => ({ conflict, offset }))
    .sort((a, b) => (order.get(a.conflict.hotkeyId) ?? Infinity) - (order.get(b.conflict.hotkeyId) ?? Infinity) || a.offset - b.offset)
    .map((entry) => entry.conflict);
}

/** `HotkeyConflictEvaluator.conflicts(replacing:with:in:rows:system:)`. */
export function conflictsReplacing(id: string, value: HotkeyBinding, bindings: Record<string, HotkeyBinding>, rows: readonly HotkeyRowDefinition[], system: HotkeySystemState): HotkeyConflict[] {
  const result = hotkeyConflicts({ ...bindings, [id]: value }, rows, system).filter((c) => c.hotkeyId === id);
  const row = rows.find((r) => r.id === id);
  if (!row || result.some((c) => c.kind === 'basil_duplicate')) return result;
  const collidingId = Object.keys(bindings).sort().find((otherId) => otherId !== id && collides(value, bindings[otherId]));
  if (collidingId) result.push(duplicateConflictWith(row, value, collidingId, rows));
  return result;
}

const DOUBLE_PRESS_ORDER = ['control', 'option', 'command', 'shift'];

/** `HotkeyAlternativeResolver.candidates(for:)`. */
export function alternativeCandidates(id: string): HotkeyBinding[] {
  switch (id) {
    case 'transcribe_audio':
    case 'assistant_session':
      return DOUBLE_PRESS_ORDER.map(doublePress);
    case 'agent_task':
      return [binding('Space', ['option', 'shift']), binding('Space', ['control', 'option']), binding('Space', ['control', 'shift']), binding('Space', ['command', 'option', 'shift'])];
    case 'conversation_toggle':
      return [binding('C', ['control', 'option']), binding('C', ['control', 'option', 'shift']), binding('V', ['control', 'option'])];
    case 'home_board_toggle':
      return [binding('H', ['control', 'option']), binding('B', ['control', 'option', 'shift']), binding('J', ['control', 'option'])];
    default:
      return [];
  }
}

export function alternativeFor(id: string, bindings: Record<string, HotkeyBinding>, rows: readonly HotkeyRowDefinition[], system: HotkeySystemState): HotkeyBinding | null {
  const current = bindings[id];
  if (!current) return null;
  return alternativeCandidates(id).find((candidate) => !collides(candidate, current) && conflictsReplacing(id, candidate, bindings, rows, system).length === 0) ?? null;
}

/** `HotkeyAlternativeResolver.alternatives`: chosen one row at a time against the working set, so no two rows get the same keys. */
export function alternativesFor(ids: string[], bindings: Record<string, HotkeyBinding>, rows: readonly HotkeyRowDefinition[], system: HotkeySystemState): Record<string, HotkeyBinding> {
  const working = { ...bindings };
  const chosen: Record<string, HotkeyBinding> = {};
  for (const id of ids) {
    const candidate = alternativeFor(id, working, rows, system);
    if (!candidate) continue;
    working[id] = candidate;
    chosen[id] = candidate;
  }
  return chosen;
}

export function conflictPayload(conflict: HotkeyConflict): Record<string, unknown> {
  return { hotkeyId: conflict.hotkeyId, kind: conflict.kind, source: conflict.source, certainty: conflict.certainty, message: conflict.message };
}

export function systemConflictPayload(conflict: SystemShortcutConflict): Record<string, unknown> {
  return { hotkeyId: conflict.hotkeyId, source: conflict.source, certainty: conflict.certainty, message: conflict.message };
}

/** `SystemShortcutConflictDetector.defaultHotkeyConflictPayloads`, which setup shows before anyone has customized a hotkey. */
export function defaultHotkeyConflictPayloads(rows: readonly HotkeyRowDefinition[], system: HotkeySystemState): Record<string, unknown>[] {
  const bindings = Object.fromEntries(rows.map((r) => [r.id, defaultBinding(r.id)]));
  return systemShortcutConflicts(bindings, rows, system.symbolicHotKeys, system.siriPreferences, system.macOSMajorVersion, desktopShortcutSet(system)).map(systemConflictPayload);
}

/** `SetupHotkeyPayload.rows`. */
export function setupHotkeyRows(bindings: Record<string, HotkeyBinding>, rows: readonly HotkeyRowDefinition[], system: HotkeySystemState): Record<string, unknown>[] {
  const conflicts = hotkeyConflicts(bindings, rows, system);
  const conflicted = rows.map((r) => r.id).filter((id) => conflicts.some((c) => c.hotkeyId === id));
  const alternatives = alternativesFor(conflicted, bindings, rows, system);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    binding: bindingPayload(bindings[row.id] ?? defaultBinding(row.id)),
    conflicts: conflicts.filter((c) => c.hotkeyId === row.id).map(conflictPayload),
    alternative: alternatives[row.id] ? bindingPayload(alternatives[row.id]) : null,
  }));
}
