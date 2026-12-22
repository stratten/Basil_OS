import { describe, expect, it } from 'vitest';
import { hotkeyKeyLabel, hotkeyModifierLabel, isWindowsPlatform } from './hotkeyKeyLabels';

const MAC = 'MacIntel';
const LINUX = 'Linux x86_64';
const WINDOWS = 'Win32';

describe('hotkeyModifierLabel', () => {
  it('uses macOS glyphs on a Mac', () => {
    expect(['command', 'option', 'control', 'shift'].map((modifier) => hotkeyModifierLabel(modifier, MAC))).toEqual(['⌘', '⌥', '⌃', '⇧']);
  });

  it('uses the words the native helper binds off macOS', () => {
    expect(['command', 'option', 'control', 'shift'].map((modifier) => hotkeyModifierLabel(modifier, LINUX))).toEqual(['Ctrl', 'Alt', 'Super', 'Shift']);
    expect(hotkeyModifierLabel('control', WINDOWS)).toBe('Win');
  });

  it('passes an unknown modifier through unchanged', () => {
    expect(hotkeyModifierLabel('hyper', LINUX)).toBe('hyper');
  });
});

describe('hotkeyKeyLabel', () => {
  it('spells special keys as words off macOS and as glyphs on a Mac', () => {
    expect(['space', 'enter', 'delete', 'escape', 'tab'].map((key) => hotkeyKeyLabel(key, MAC))).toEqual(['␣', '⏎', '⌫', '⎋', '⇥']);
    expect(['space', 'enter', 'delete', 'escape', 'tab'].map((key) => hotkeyKeyLabel(key, LINUX))).toEqual(['Space', 'Enter', 'Backspace', 'Esc', 'Tab']);
    expect(hotkeyKeyLabel('f8', LINUX)).toBe('F8');
  });
});

describe('isWindowsPlatform', () => {
  it('recognizes Windows only', () => {
    expect(isWindowsPlatform(WINDOWS)).toBe(true);
    expect(isWindowsPlatform(LINUX)).toBe(false);
    expect(isWindowsPlatform('Darwin')).toBe(false);
  });
});
