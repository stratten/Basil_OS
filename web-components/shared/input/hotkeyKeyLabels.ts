import { isMacPlatform } from './platformShortcuts';

/** Windows calls the Super key "Win"; Linux calls it "Super". The platform string is the web view's unless a test passes one. */
export function isWindowsPlatform(platform?: string): boolean {
  const raw = platform ?? (typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent || '');
  return /win/i.test(raw) && !/darwin/i.test(raw);
}

/**
 * A modifier's key cap. Bindings keep their macOS names, and off macOS the native helper binds Command as Ctrl, Control as the Super (Windows) key, Option as Alt and Shift as Shift, so those are the words shown there instead of macOS glyphs.
 */
export function hotkeyModifierLabel(modifier: string, platform?: string): string {
  const mac = isMacPlatform(platform);
  switch (modifier.toLowerCase()) {
    case 'command':
    case 'cmd':
      return mac ? '⌘' : 'Ctrl';
    case 'control':
    case 'ctrl':
      if (mac) return '⌃';
      return isWindowsPlatform(platform) ? 'Win' : 'Super';
    case 'option':
    case 'alt':
      return mac ? '⌥' : 'Alt';
    case 'shift':
      return mac ? '⇧' : 'Shift';
    default:
      return modifier;
  }
}

/** A binding's main key: macOS glyphs for the special keys on a Mac, the words elsewhere, and any other key upper-cased. */
export function hotkeyKeyLabel(key: string, platform?: string): string {
  const mac = isMacPlatform(platform);
  switch (key.toLowerCase()) {
    case 'space':
      return mac ? '␣' : 'Space';
    case 'return':
    case 'enter':
      return mac ? '⏎' : 'Enter';
    case 'delete':
      return mac ? '⌫' : 'Backspace';
    case 'escape':
      return mac ? '⎋' : 'Esc';
    case 'tab':
      return mac ? '⇥' : 'Tab';
    default:
      return key.toUpperCase();
  }
}
