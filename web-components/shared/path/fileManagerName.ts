import { isMacPlatform } from '../input/platformShortcuts';

/** What the system's file manager is called, for labels such as "Reveal in Finder": Finder on macOS, File Explorer on Windows, and Files on Linux, where the desktop's own file manager varies. Accepts a platform name so tests are deterministic. */
export function fileManagerName(platformOverride?: string): string {
  if (isMacPlatform(platformOverride)) return 'Finder';
  const raw = platformOverride ?? (typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent || '');
  return /win/i.test(raw) ? 'File Explorer' : 'Files';
}
