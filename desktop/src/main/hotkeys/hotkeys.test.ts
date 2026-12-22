import { describe, expect, it } from 'vitest';
import { HOTKEY_ROW_CATALOG } from './hotkeySync';
import { alternativesFor, conflictsReplacing, defaultHotkeyConflictPayloads, hotkeyConflicts, setupHotkeyRows, type HotkeySystemState } from './hotkeyConflicts';
import { acceleratorKey, basilAcceleratorKey } from './desktopShortcutConflicts';
import { binding, defaultBinding, displayString, doublePress, parseDisplayString } from './hotkeyModel';
import { readHotkeySystemState } from './hotkeySystemState';
import { HotkeyCaptureState, type RecorderInput } from './hotkeyRecorder';

const rows = HOTKEY_ROW_CATALOG;
const defaults = () => Object.fromEntries(rows.map((r) => [r.id, defaultBinding(r.id, 'darwin')]));
const quiet: HotkeySystemState = { symbolicHotKeys: null, siriPreferences: null, functionKeysAreStandard: true, macOSMajorVersion: 27 };
const shortcut = (keyCode: number, mask: number, enabled = true) => ({ enabled, value: { type: 'standard', parameters: [32, keyCode, mask] } });

describe('hotkey model', () => {
  it('parses recorder strings and shows bindings as Swift does', () => {
    expect(parseDisplayString('⌘⌥F8', true)).toMatchObject({ key: 'F8', modifiers: ['command', 'option'], isDoublePress: false });
    expect(parseDisplayString('⌥+⌥', true)).toMatchObject({ key: '', isDoublePress: true, doublePressKey: 'option' });
    expect(displayString(binding('Space', ['option']), 'darwin')).toBe('⌥␣');
    expect(displayString(doublePress('command'), 'darwin')).toBe('⌘⌘');
    expect(displayString(binding('Space', ['option', 'shift']), 'linux')).toBe('Alt+Shift+Space');
    expect(displayString(doublePress('command'), 'linux')).toBe('Ctrl Ctrl');
    expect(displayString(binding('B', ['option', 'control']), 'win32')).toBe('Alt+Win+B');
    expect(displayString(binding('B', ['option', 'control']), 'linux')).toBe('Alt+Super+B');
  });

  it('defaults the agent-task shortcut to Alt+Shift+Space on Linux only, and changes no other row', () => {
    expect(defaultBinding('agent_task', 'linux')).toMatchObject({ key: 'Space', modifiers: ['option', 'shift'] });
    expect(defaultBinding('agent_task', 'darwin')).toMatchObject({ key: 'Space', modifiers: ['option'] });
    expect(defaultBinding('agent_task', 'win32')).toMatchObject({ key: 'Space', modifiers: ['option'] });
    for (const row of rows.filter((r) => r.id !== 'agent_task')) {
      expect(defaultBinding(row.id, 'linux')).toEqual(defaultBinding(row.id, 'darwin'));
    }
  });
});

describe('hotkey conflicts', () => {
  it('finds nothing on a quiet Mac with the defaults', () => {
    expect(hotkeyConflicts(defaults(), rows, quiet)).toEqual([]);
  });

  it('reports Spotlight on Option-Space and media keys for F8', () => {
    const system = { ...quiet, functionKeysAreStandard: false, symbolicHotKeys: { '64': shortcut(49, 524_288) } };
    const found = hotkeyConflicts(defaults(), rows, system);
    expect(found.map((c) => [c.hotkeyId, c.kind, c.source])).toEqual([
      ['conversation_toggle', 'media_key', "this Mac's media keys"],
      ['agent_task', 'mac_shortcut', 'Spotlight'],
    ]);
    expect(found[1].message).toBe('Paprika (⌥␣) is also used by Spotlight. Choose another shortcut for it here, or change the macOS shortcut in System Settings, Keyboard, Keyboard Shortcuts.');
  });

  it('treats a doubled Command as possibly Siri on macOS 15 to 26 when Siri wrote no preference', () => {
    expect(defaultHotkeyConflictPayloads(rows, { ...quiet, macOSMajorVersion: 26 })).toEqual([expect.objectContaining({ hotkeyId: 'transcribe_audio', source: 'Siri', certainty: 'possible' })]);
    expect(defaultHotkeyConflictPayloads(rows, { ...quiet, macOSMajorVersion: 26, siriPreferences: { AssistantEnabled: false } })).toEqual([]);
  });

  it('flags duplicates and offers alternatives that never collide with each other', () => {
    const bindings = { ...defaults(), home_board_toggle: binding('Space', ['option']) };
    const found = hotkeyConflicts(bindings, rows, quiet);
    expect(found).toEqual([expect.objectContaining({ hotkeyId: 'home_board_toggle', kind: 'basil_duplicate', source: 'Paprika' })]);
    expect(conflictsReplacing('conversation_toggle', binding('B', ['control', 'option']), defaults(), rows, quiet)[0]).toMatchObject({ kind: 'basil_duplicate', source: 'Open Basil Home' });
    const both = { ...defaults(), transcribe_audio: doublePress('shift'), assistant_session: doublePress('shift') };
    const chosen = alternativesFor(['transcribe_audio', 'assistant_session'], both, rows, quiet);
    expect(chosen.transcribe_audio?.doublePressKey).toBe('control');
    expect(chosen.assistant_session?.doublePressKey).toBe('option');
    expect(setupHotkeyRows(bindings, rows, quiet).find((r) => r.id === 'home_board_toggle')?.alternative).toMatchObject({ key: 'H', modifiers: ['control', 'option'] });
  });
});

describe('desktop shortcut conflicts on Linux', () => {
  const gnome: HotkeySystemState = {
    symbolicHotKeys: null,
    siriPreferences: null,
    functionKeysAreStandard: true,
    macOSMajorVersion: 0,
    desktop: 'GNOME',
    desktopShortcuts: [
      { source: 'activate-window-menu', accelerator: '<Alt>space' },
      { source: 'switch-input-source', accelerator: '<Super>space' },
      { source: 'screenshot', accelerator: 'Print' },
      { source: 'toggle-maximized', accelerator: '<Super>Up' },
    ],
  };
  const linuxDefaults = () => Object.fromEntries(rows.map((r) => [r.id, defaultBinding(r.id, 'linux')]));
  const alt = binding('Space', ['option']);

  it('compares accelerators regardless of modifier order, case and GTK modifier aliases', () => {
    expect(acceleratorKey('<Shift><Super>B')).toBe(acceleratorKey('<Super><Shift>b'));
    expect(acceleratorKey('<Primary>a')).toBe(acceleratorKey('<Control>A'));
    expect(acceleratorKey('<Mod1>space')).toBe(acceleratorKey('<Alt>space'));
    expect(acceleratorKey('<Alt>')).toBeNull();
    expect(acceleratorKey('<Hyper>x')).toBeNull();
    expect(basilAcceleratorKey(binding('Space', ['option']))).toBe(acceleratorKey('<Alt>space'));
    expect(basilAcceleratorKey(binding('B', ['control', 'option']))).toBe(acceleratorKey('<Alt><Super>b'));
    expect(basilAcceleratorKey(binding('A', ['command', 'shift']))).toBe(acceleratorKey('<Primary><Shift>a'));
    expect(basilAcceleratorKey(doublePress('option'))).toBeNull();
    expect(basilAcceleratorKey(binding('', []))).toBeNull();
  });

  it('warns that Alt+Space belongs to the GNOME window menu, which is what a Linux profile created before the new default still has', () => {
    const found = hotkeyConflicts({ ...linuxDefaults(), agent_task: alt }, rows, gnome);
    expect(found).toEqual([
      {
        hotkeyId: 'agent_task',
        kind: 'desktop_shortcut',
        source: 'the GNOME shortcut "activate window menu"',
        certainty: 'exact',
        message: 'Paprika (Alt+Space) is also used by the GNOME shortcut "activate window menu", and GNOME handles those keys before Basil sees them, so this shortcut will not fire. Choose another shortcut for it here, or change that shortcut in Settings, Keyboard, Keyboard Shortcuts.',
      },
    ]);
  });

  it('finds nothing for the Linux defaults, and offers Alt+Shift+Space in place of Alt+Space', () => {
    expect(hotkeyConflicts(linuxDefaults(), rows, gnome)).toEqual([]);
    const row = setupHotkeyRows({ ...linuxDefaults(), agent_task: alt }, rows, gnome).find((r) => r.id === 'agent_task');
    expect(row?.alternative).toMatchObject({ key: 'Space', modifiers: ['option', 'shift'] });
    expect(row?.conflicts).toEqual([expect.objectContaining({ kind: 'desktop_shortcut' })]);
  });

  it('reports a bare key the desktop owns and one conflict per distinct desktop shortcut', () => {
    const twice: HotkeySystemState = { ...gnome, desktopShortcuts: [...(gnome.desktopShortcuts ?? []), { source: 'screenshot', accelerator: 'Print' }, { source: 'screenshot-window', accelerator: 'Print' }] };
    const found = hotkeyConflicts({ ...linuxDefaults(), conversation_toggle: binding('Print', []) }, rows, twice);
    expect(found.map((c) => c.source)).toEqual(['the GNOME shortcut "screenshot"', 'the GNOME shortcut "screenshot window"']);
  });

  it('says nothing when the desktop shortcuts could not be read, and nothing when none are bound', () => {
    const unreadable = { ...gnome, desktop: null, desktopShortcuts: null };
    expect(hotkeyConflicts({ ...linuxDefaults(), agent_task: alt }, rows, unreadable)).toEqual([]);
    expect(hotkeyConflicts({ ...linuxDefaults(), agent_task: alt }, rows, { ...gnome, desktopShortcuts: [] })).toEqual([]);
  });

  it('does not show the Mac-worded media-key warning when function keys are ordinary keys', () => {
    expect(hotkeyConflicts(linuxDefaults(), rows, gnome).some((c) => c.kind === 'media_key')).toBe(false);
  });

  it('leaves the macOS checks unchanged when no desktop list is present', () => {
    expect(hotkeyConflicts(defaults(), rows, quiet)).toEqual([]);
    expect(hotkeyConflicts(defaults(), rows, { ...quiet, symbolicHotKeys: { '64': shortcut(49, 524_288) } }).map((c) => c.kind)).toEqual(['mac_shortcut']);
  });
});

describe('reading the helper reply', () => {
  const reply = (value: unknown) => readHotkeySystemState(async () => value);

  it('carries the Linux desktop shortcuts through and drops malformed entries', async () => {
    const state = await reply({ functionKeysAreStandard: true, desktop: 'GNOME', desktopShortcuts: [{ source: 'close', accelerator: '<Alt>F4' }, { source: 3 }, null, { accelerator: 'x' }] });
    expect(state).toMatchObject({ functionKeysAreStandard: true, desktop: 'GNOME', desktopShortcuts: [{ source: 'close', accelerator: '<Alt>F4' }] });
  });

  it('keeps a missing list missing, so an unreadable desktop is not mistaken for an empty one', async () => {
    expect(await reply({ functionKeysAreStandard: true })).toMatchObject({ desktop: null, desktopShortcuts: null });
    expect(await readHotkeySystemState(async () => { throw new Error('no helper'); })).toMatchObject({ desktopShortcuts: null, functionKeysAreStandard: false });
  });
});

describe('hotkey capture', () => {
  const key = (code: string, extra: Partial<RecorderInput> = {}): RecorderInput => ({ type: 'keyDown', key: code, code, isAutoRepeat: false, shift: false, control: false, alt: false, meta: false, ...extra });

  it('records a key with its held modifiers in Swift order', () => {
    expect(new HotkeyCaptureState().handle(key('KeyK', { key: '˚', alt: true, meta: true }), 0)).toEqual({ consumed: true, captured: '⌘⌥K' });
    expect(new HotkeyCaptureState().handle(key('Space', { key: ' ', alt: true }), 0)).toEqual({ consumed: true, captured: '⌥Space' });
    expect(new HotkeyCaptureState().handle(key('F8'), 0)).toEqual({ consumed: true, captured: 'F8' });
  });

  it('records a modifier pressed twice within 0.3 seconds, and not slower', () => {
    const state = new HotkeyCaptureState();
    expect(state.handle(key('AltLeft', { key: 'Alt', alt: true }), 0)).toEqual({ consumed: true });
    expect(state.handle({ ...key('AltLeft', { key: 'Alt' }), type: 'keyUp' }, 100)).toEqual({ consumed: true });
    expect(state.handle(key('AltLeft', { key: 'Alt', alt: true }), 250)).toEqual({ consumed: true, captured: '⌥+⌥' });
    const slow = new HotkeyCaptureState();
    slow.handle(key('MetaLeft', { key: 'Meta' }), 0);
    expect(slow.handle(key('MetaLeft', { key: 'Meta' }), 400)).toEqual({ consumed: true });
  });
});
