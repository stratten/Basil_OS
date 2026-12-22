import type { DesktopShortcut, HotkeySystemState } from './hotkeyConflicts';

/** The helper's `desktopShortcuts`, or null when it sent none, which means the desktop's shortcuts could not be read. Entries that are not a source and an accelerator are dropped. */
function desktopShortcutsOrNull(value: unknown): DesktopShortcut[] | null {
  if (!Array.isArray(value)) return null;
  const shortcuts: DesktopShortcut[] = [];
  for (const entry of value) {
    const record = recordOrNull(entry);
    if (typeof record?.source === 'string' && typeof record.accelerator === 'string') shortcuts.push({ source: record.source, accelerator: record.accelerator });
  }
  return shortcuts;
}

const recordOrNull = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** `HotkeyConflictEvaluator.readSystemState`, read through the helper. When the helper cannot answer, no macOS shortcut is reported, which is what the Swift reads return for missing preferences. */
export async function readHotkeySystemState(forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>): Promise<HotkeySystemState> {
  const raw = recordOrNull(await forwardToNativeHelper('system.shortcutPreferences', {}).catch(() => null));
  return {
    symbolicHotKeys: recordOrNull(raw?.symbolicHotKeys),
    siriPreferences: recordOrNull(raw?.siriPreferences),
    functionKeysAreStandard: raw?.functionKeysAreStandard === true,
    macOSMajorVersion: typeof raw?.macOSMajorVersion === 'number' ? raw.macOSMajorVersion : 0,
    desktop: typeof raw?.desktop === 'string' ? raw.desktop : null,
    desktopShortcuts: desktopShortcutsOrNull(raw?.desktopShortcuts),
  };
}
