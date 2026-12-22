import { modifierKeyFrom, type HotkeyBinding } from './hotkeyModel';
import type { DesktopShortcut, HotkeySystemState, SystemShortcutConflict } from './hotkeyConflicts';

/** The desktop's name and what it has bound; what `systemShortcutConflicts` compares Basil's bindings against. */
export interface DesktopShortcutSet {
  name: string;
  shortcuts: readonly DesktopShortcut[];
}

/** Basil names modifiers as macOS does. On Linux the helper registers Command as Ctrl, Control as Super and Option as Alt (see `preferred_trigger` in the Linux helper), so the same mapping is used here. */
const DESKTOP_MODIFIER_FOR_BASIL = { option: 'alt', command: 'ctrl', control: 'super', shift: 'shift' } as const;
/** GTK accelerator modifier names. `<Primary>` is Ctrl on Linux and `<Meta>` is Alt on GNOME. */
const GTK_MODIFIERS: Readonly<Record<string, string>> = { primary: 'ctrl', control: 'ctrl', ctrl: 'ctrl', alt: 'alt', mod1: 'alt', meta: 'alt', shift: 'shift', super: 'super', mod4: 'super' };
const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'super'];
const GTK_MODIFIER_PREFIX = /^<([A-Za-z0-9]+)>/;

const canonical = (modifiers: ReadonlySet<string>, key: string) => `${MODIFIER_ORDER.filter((m) => modifiers.has(m)).join('+')}|${key.toLowerCase()}`;

/** A GTK accelerator such as `<Shift><Super>b` in a form that can be compared, or null when it uses a modifier this check does not know. */
export function acceleratorKey(accelerator: string): string | null {
  const modifiers = new Set<string>();
  let rest = accelerator.trim();
  for (let match = GTK_MODIFIER_PREFIX.exec(rest); match; match = GTK_MODIFIER_PREFIX.exec(rest)) {
    const modifier = GTK_MODIFIERS[match[1].toLowerCase()];
    if (!modifier) return null;
    modifiers.add(modifier);
    rest = rest.slice(match[0].length);
  }
  return rest ? canonical(modifiers, rest) : null;
}

/** A Basil binding in the same comparable form. Double-press bindings and bindings without a key have no accelerator, so the desktop cannot have taken them. */
export function basilAcceleratorKey(value: HotkeyBinding): string | null {
  if (value.isDoublePress || !value.key) return null;
  const modifiers = new Set<string>();
  for (const modifier of value.modifiers) {
    const named = modifierKeyFrom(modifier);
    if (!named) return null;
    modifiers.add(DESKTOP_MODIFIER_FOR_BASIL[named]);
  }
  return canonical(modifiers, value.key);
}

/** How a Linux user reads a binding, for example "Alt+Shift+Space". */
export function linuxDisplayString(value: HotkeyBinding): string {
  const modifiers = new Set<string>(value.modifiers.map(modifierKeyFrom).filter((m): m is NonNullable<typeof m> => m !== null).map((m) => DESKTOP_MODIFIER_FOR_BASIL[m]));
  const names: Readonly<Record<string, string>> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', super: 'Super' };
  const key = value.key.length === 1 ? value.key.toUpperCase() : value.key.charAt(0).toUpperCase() + value.key.slice(1);
  return [...MODIFIER_ORDER.filter((m) => modifiers.has(m)).map((m) => names[m]), key].join('+');
}

/** `activate-window-menu` as the words a person would say. */
const readableSource = (source: string) => source.replace(/[-_]+/g, ' ').trim();

/** What the host reads from the helper's reply, or null when the desktop's shortcuts could not be read. An empty list is a real answer (nothing is bound). */
export function desktopShortcutSet(system: HotkeySystemState): DesktopShortcutSet | null {
  return Array.isArray(system.desktopShortcuts) ? { name: system.desktop || 'desktop', shortcuts: system.desktopShortcuts } : null;
}

/** The desktop shortcuts that use exactly the keys of `value`, one conflict per shortcut. The desktop handles these keys before Basil is told about them, so the Basil binding is registered but never fires. */
export function desktopShortcutConflicts(hotkeyId: string, title: string, value: HotkeyBinding, desktop: DesktopShortcutSet | null | undefined): SystemShortcutConflict[] {
  const wanted = basilAcceleratorKey(value);
  if (!desktop || wanted === null) return [];
  const seen = new Set<string>();
  const found: SystemShortcutConflict[] = [];
  for (const shortcut of desktop.shortcuts) {
    if (acceleratorKey(shortcut.accelerator) !== wanted) continue;
    const source = `the ${desktop.name} shortcut "${readableSource(shortcut.source)}"`;
    if (seen.has(source)) continue;
    seen.add(source);
    found.push({
      hotkeyId,
      kind: 'desktop_shortcut',
      source,
      certainty: 'exact',
      message: `${title} (${linuxDisplayString(value)}) is also used by ${source}, and ${desktop.name} handles those keys before Basil sees them, so this shortcut will not fire. Choose another shortcut for it here, or change that shortcut in Settings, Keyboard, Keyboard Shortcuts.`,
    });
  }
  return found;
}
