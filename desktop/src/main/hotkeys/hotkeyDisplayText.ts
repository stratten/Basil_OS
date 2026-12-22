/**
 * How a hotkey reads to the person, per platform. Bindings keep their macOS names; off macOS the native helper binds Command as Ctrl, Control as the Super (Windows) key, Option as Alt and Shift as Shift, so those words are shown there instead of macOS glyphs.
 */
export function modifierDisplay(modifier: string, platform: NodeJS.Platform = process.platform): string {
  const mac = platform === 'darwin';
  switch (modifier.toLowerCase()) {
    case 'option':
    case 'alt':
      return mac ? '⌥' : 'Alt';
    case 'command':
    case 'cmd':
      return mac ? '⌘' : 'Ctrl';
    case 'control':
    case 'ctrl':
      if (mac) return '⌃';
      return platform === 'win32' ? 'Win' : 'Super';
    case 'shift':
      return mac ? '⇧' : 'Shift';
    default:
      return modifier;
  }
}

/** A binding's main key: the Space glyph on macOS, the word elsewhere, and any other key upper-cased. */
export function keyDisplay(key: string, platform: NodeJS.Platform = process.platform): string {
  if (key.toLowerCase() === 'space') return platform === 'darwin' ? '␣' : 'Space';
  return key.toUpperCase();
}

/** Glyphs sit together on macOS ("⌥␣"); words need a separator elsewhere ("Alt+Shift+Space"). */
export function joinHotkeyDisplay(parts: string[], platform: NodeJS.Platform = process.platform): string {
  return parts.join(platform === 'darwin' ? '' : '+');
}

/** A double-press reads "⌘⌘" on macOS and "Ctrl Ctrl" elsewhere. */
export function doublePressDisplay(modifier: string, platform: NodeJS.Platform = process.platform): string {
  const symbol = modifierDisplay(modifier, platform);
  return platform === 'darwin' ? `${symbol}${symbol}` : `${symbol} ${symbol}`;
}
