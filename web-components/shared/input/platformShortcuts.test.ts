import { describe, expect, it } from 'vitest';
import { formatPrimaryShortcut, hasPrimaryModifier, isMacPlatform } from './platformShortcuts';

describe('platformShortcuts', () => {
  it('detects macOS vs Windows and Linux overrides', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('darwin')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);
    expect(isMacPlatform('Linux x86_64')).toBe(false);
  });

  it('matches Cmd on macOS and Ctrl on Windows/Linux without opposing modifiers', () => {
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: false }, 'MacIntel')).toBe(true);
    expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true }, 'MacIntel')).toBe(false);
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: true }, 'MacIntel')).toBe(false);

    expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true }, 'Win32')).toBe(true);
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: false }, 'Win32')).toBe(false);
    expect(hasPrimaryModifier({ metaKey: true, ctrlKey: true }, 'Win32')).toBe(false);

    expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true }, 'Linux x86_64')).toBe(true);
  });

  it('formats shortcut labels for macOS and Windows/Linux tooltips', () => {
    expect(formatPrimaryShortcut('B', { platformOverride: 'MacIntel' })).toBe('⌘B');
    expect(formatPrimaryShortcut('E', { shift: true, platformOverride: 'MacIntel' })).toBe('⌘⇧E');
    expect(formatPrimaryShortcut('C', { alt: true, platformOverride: 'MacIntel' })).toBe('⌘⌥C');

    expect(formatPrimaryShortcut('B', { platformOverride: 'Win32' })).toBe('Ctrl+B');
    expect(formatPrimaryShortcut('E', { shift: true, platformOverride: 'Win32' })).toBe('Ctrl+Shift+E');
    expect(formatPrimaryShortcut('C', { alt: true, platformOverride: 'Linux x86_64' })).toBe('Ctrl+Alt+C');
  });
});
