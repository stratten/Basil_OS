import { describe, expect, it } from 'vitest';
import {
  backendHotkeyToUi,
  convertBackendHotkeysToHelperBindings,
  keyNameToMacKeyCode,
  uiHotkeyToBackend,
} from './hotkeySync';

describe('hotkeySync', () => {
  it('maps macOS key names to ANSI virtual key codes', () => {
    expect(keyNameToMacKeyCode('Space')).toBe(49);
    expect(keyNameToMacKeyCode('B')).toBe(11);
    expect(keyNameToMacKeyCode('F8')).toBe(100);
    expect(keyNameToMacKeyCode('')).toBeNull();
  });

  it('accepts every key the Swift host accepted, plus the symbols the recorder writes', () => {
    expect(keyNameToMacKeyCode('-')).toBe(27);
    expect(keyNameToMacKeyCode('/')).toBe(44);
    expect(keyNameToMacKeyCode('`')).toBe(50);
    expect(keyNameToMacKeyCode('up')).toBe(126);
    expect(keyNameToMacKeyCode('backspace')).toBe(51);
    expect(keyNameToMacKeyCode('↑')).toBe(126);
    expect(keyNameToMacKeyCode('⎋')).toBe(53);
    expect(keyNameToMacKeyCode(' ')).toBe(49);
    expect(keyNameToMacKeyCode('§')).toBeNull();
  });

  it('converts enabled chord and double-press backend hotkeys into native helper bindings', () => {
    const bindings = convertBackendHotkeysToHelperBindings({
      transcribe_audio: { key: '', modifiers: [], enabled: true, is_double_press: true, double_press_key: 'command' },
      conversation_toggle: { key: 'F8', modifiers: [], enabled: true, is_double_press: false, double_press_key: null },
      agent_task: { key: 'Space', modifiers: ['option'], enabled: true, is_double_press: false, double_press_key: null },
      home_board_toggle: { key: 'B', modifiers: ['control', 'option'], enabled: true, is_double_press: false, double_press_key: null },
      disabled_one: { key: 'F6', modifiers: [], enabled: false, is_double_press: false, double_press_key: null },
    });

    expect(bindings).toHaveLength(4);
    expect(bindings.find((b) => b.id === 'transcribe_audio')).toMatchObject({
      doublePressModifier: 'command',
      keyCode: -1,
    });
    expect(bindings.find((b) => b.id === 'agent_task')).toMatchObject({
      keyCode: 49,
      modifiers: ['option'],
    });
    expect(bindings.find((b) => b.id === 'home_board_toggle')).toMatchObject({
      keyCode: 11,
      modifiers: ['control', 'option'],
    });
  });

  it('round-trips backend and UI hotkey bindings', () => {
    const ui = backendHotkeyToUi({
      key: 'Space',
      modifiers: ['option'],
      enabled: true,
      is_double_press: false,
      double_press_key: null,
    });
    expect(ui).toEqual({
      key: 'Space',
      modifiers: ['option'],
      enabled: true,
      isDoublePress: false,
      doublePressKey: null,
    });
    expect(uiHotkeyToBackend(ui, 'Paprika')).toEqual({
      key: 'Space',
      modifiers: ['option'],
      enabled: true,
      is_double_press: false,
      double_press_key: null,
      description: 'Paprika',
    });
  });
});
