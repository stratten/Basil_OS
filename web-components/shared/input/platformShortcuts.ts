export interface ShortcutModifierEvent {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Returns true when running on macOS. Checks `navigator.userAgentData.platform` when available, falling back to `navigator.platform` and `navigator.userAgent`. Accepts an optional explicit platform override for deterministic unit tests.
 */
export function isMacPlatform(platformOverride?: string): boolean {
  if (typeof platformOverride === 'string') {
    return /mac|darwin/i.test(platformOverride);
  }
  if (typeof navigator === 'undefined') {
    return true;
  }
  const uaDataPlatform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  if (typeof uaDataPlatform === 'string' && uaDataPlatform.length > 0) {
    return /mac/i.test(uaDataPlatform);
  }
  const raw = navigator.platform || navigator.userAgent || '';
  return /mac|darwin/i.test(raw);
}

/**
 * Returns true when the platform's primary command modifier (Cmd on macOS, Ctrl on Windows/Linux) is pressed without the opposing modifier.
 */
export function hasPrimaryModifier(
  event: Pick<ShortcutModifierEvent, 'metaKey' | 'ctrlKey'>,
  platformOverride?: string,
): boolean {
  if (isMacPlatform(platformOverride)) {
    return event.metaKey && !event.ctrlKey;
  }
  return event.ctrlKey && !event.metaKey;
}

/**
 * Formats a shortcut label for tooltips using platform conventions (`⌘B` on macOS, `Ctrl+B` on Windows/Linux).
 */
export function formatPrimaryShortcut(
  keyLabel: string,
  options: { shift?: boolean; alt?: boolean; platformOverride?: string } = {},
): string {
  const mac = isMacPlatform(options.platformOverride);
  if (mac) {
    const parts = ['⌘'];
    if (options.alt) parts.push('⌥');
    if (options.shift) parts.push('⇧');
    parts.push(keyLabel);
    return parts.join('');
  }
  const parts = ['Ctrl'];
  if (options.alt) parts.push('Alt');
  if (options.shift) parts.push('Shift');
  parts.push(keyLabel);
  return parts.join('+');
}
