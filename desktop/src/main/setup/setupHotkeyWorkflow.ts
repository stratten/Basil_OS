import type { BackendHotkeyBinding, HotkeyRowDefinition } from '../hotkeys/hotkeySync';
import { alternativesFor, conflictPayload, conflictsReplacing, hotkeyConflicts, setupHotkeyRows, type HotkeySystemState } from '../hotkeys/hotkeyConflicts';
import { bindingFromBackend, bindingPayload, bindingToBackend, isFunctionKey, modifierKeyFrom, type HotkeyBinding } from '../hotkeys/hotkeyModel';

export const SETUP_HOTKEY_ERRORS = {
  unknownHotkey: "I don't recognize that hotkey.",
  notLoaded: "I couldn't read your hotkeys yet. You can see and change them in Settings, Hotkeys.",
  emptyKey: "That shortcut has no key. Press the keys you want to use.",
  invalidDoublePress: "I can't use that double-press. Press a modifier key twice, such as Control.",
  needsModifier: "Add a modifier key such as Control or Option, so this shortcut doesn't fire while you type.",
} as const;

const GENERIC_FAILURE = "I couldn't read or save your hotkeys just now. You can change them in Settings, Hotkeys.";

export class SetupHotkeyError extends Error {}

/** `SetupHotkeyError.message(for:)`: the sentence the page shows for any failure, including a network error. */
export function setupHotkeyMessage(error: unknown): string {
  return error instanceof SetupHotkeyError ? error.message : GENERIC_FAILURE;
}

/** `SetupHotkeyPayload.validate`. */
export function validateSetupBinding(value: HotkeyBinding): void {
  if (value.isDoublePress) {
    if (!value.doublePressKey || !modifierKeyFrom(value.doublePressKey)) throw new SetupHotkeyError(SETUP_HOTKEY_ERRORS.invalidDoublePress);
    return;
  }
  if (!value.key.trim()) throw new SetupHotkeyError(SETUP_HOTKEY_ERRORS.emptyKey);
  if (!value.modifiers.some((m) => modifierKeyFrom(m)) && !isFunctionKey(value.key)) throw new SetupHotkeyError(SETUP_HOTKEY_ERRORS.needsModifier);
}

export interface SetupHotkeyStore {
  load(): Promise<Record<string, BackendHotkeyBinding>>;
  /** Saves and then refreshes the helper's hotkeys, as `LiveSetupHotkeyStore.save` does. */
  save(bindings: Record<string, BackendHotkeyBinding>): Promise<void>;
}

export interface RequestedBinding {
  key: string;
  modifiers: string[];
  isDoublePress: boolean;
  doublePressKey: string | null;
}

/** Port of `SetupHotkeyWorkflow`: check the person's hotkeys, save one, or fix every clash. It owns the decisions, so a stale page never saves a clash by accident. */
export class SetupHotkeyWorkflow {
  constructor(
    private readonly store: SetupHotkeyStore,
    private readonly rows: readonly HotkeyRowDefinition[],
    private readonly readSystemState: () => Promise<HotkeySystemState>,
  ) {}

  async evaluate(): Promise<Record<string, unknown>> {
    const bindings = await this.currentBindings();
    return { rows: setupHotkeyRows(bindings, this.rows, await this.readSystemState()) };
  }

  /** Keys that clash are not saved unless acknowledged. With `checkOnly` nothing is saved and `saved` means the keys would be accepted. */
  async apply(id: string, requested: RequestedBinding, acknowledgeConflict: boolean, checkOnly: boolean): Promise<{ saved: boolean; payload: Record<string, unknown> }> {
    if (!this.rows.some((row) => row.id === id)) throw new SetupHotkeyError(SETUP_HOTKEY_ERRORS.unknownHotkey);
    const bindings = await this.currentBindings();
    const existing = bindings[id];
    if (!existing) throw new SetupHotkeyError(SETUP_HOTKEY_ERRORS.unknownHotkey);
    const next: HotkeyBinding = { key: requested.key, enabled: true, modifiers: requested.modifiers, description: existing.description, isDoublePress: requested.isDoublePress, doublePressKey: requested.doublePressKey };
    validateSetupBinding(next);
    const system = await this.readSystemState();
    const conflicts = conflictsReplacing(id, next, bindings, this.rows, system);
    if (conflicts.length > 0 && !acknowledgeConflict) {
      return { saved: false, payload: { saved: false, conflicts: conflicts.map(conflictPayload), rows: setupHotkeyRows(bindings, this.rows, system) } };
    }
    const updated = { ...bindings, [id]: next };
    if (!checkOnly) await this.store.save(toBackend(updated));
    return { saved: true, payload: { saved: true, conflicts: [], rows: setupHotkeyRows(updated, this.rows, system) } };
  }

  /** Switches every clashing row that has a safe replacement in one save. Rows in `excluding` were already decided by the person and are never switched here. */
  async resolveConflicts(excluding: ReadonlySet<string>): Promise<{ changed: boolean; payload: Record<string, unknown> }> {
    const bindings = await this.currentBindings();
    const system = await this.readSystemState();
    const conflicts = hotkeyConflicts(bindings, this.rows, system);
    const conflicted = this.rows.map((row) => row.id).filter((id) => !excluding.has(id) && conflicts.some((c) => c.hotkeyId === id));
    const alternatives = alternativesFor(conflicted, bindings, this.rows, system);
    const updated = { ...bindings };
    const changes: Record<string, unknown>[] = [];
    const unresolved: Record<string, unknown>[] = [];
    for (const row of this.rows) {
      if (!conflicted.includes(row.id)) continue;
      const first = conflicts.find((c) => c.hotkeyId === row.id);
      const replacement = alternatives[row.id];
      const current = bindings[row.id];
      if (!replacement || !current) {
        unresolved.push({ id: row.id, title: row.title, message: first?.message ?? '' });
        continue;
      }
      updated[row.id] = { ...replacement, enabled: true, description: current.description };
      changes.push({ id: row.id, title: row.title, from: bindingPayload(current), to: bindingPayload(replacement), reason: first?.source ?? 'another shortcut' });
    }
    if (changes.length > 0) await this.store.save(toBackend(updated));
    return { changed: changes.length > 0, payload: { changes, unresolved } };
  }

  private async currentBindings(): Promise<Record<string, HotkeyBinding>> {
    const loaded = await this.store.load();
    const entries = Object.entries(loaded);
    if (entries.length === 0) throw new SetupHotkeyError(SETUP_HOTKEY_ERRORS.notLoaded);
    return Object.fromEntries(entries.map(([id, raw]) => [id, bindingFromBackend(raw)]));
  }
}

function toBackend(bindings: Record<string, HotkeyBinding>): Record<string, BackendHotkeyBinding> {
  return Object.fromEntries(Object.entries(bindings).map(([id, value]) => [id, bindingToBackend(value)]));
}
