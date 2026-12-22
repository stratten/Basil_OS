// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { getBindingCapSymbols, keyDisplaySymbol, modifierSymbol } from './HotkeyKeyCap'

const MAC = 'MacIntel'
const LINUX = 'Linux x86_64'
const WINDOWS = 'Win32'

describe('modifierSymbol', () => {
  it('maps every known modifier name and alias to a macOS glyph on macOS', () => {
    expect(modifierSymbol('command', MAC)).toBe('⌘')
    expect(modifierSymbol('cmd', MAC)).toBe('⌘')
    expect(modifierSymbol('control', MAC)).toBe('⌃')
    expect(modifierSymbol('ctrl', MAC)).toBe('⌃')
    expect(modifierSymbol('option', MAC)).toBe('⌥')
    expect(modifierSymbol('alt', MAC)).toBe('⌥')
    expect(modifierSymbol('shift', MAC)).toBe('⇧')
  })

  it('names the keys the native helper binds on Linux', () => {
    expect(modifierSymbol('command', LINUX)).toBe('Ctrl')
    expect(modifierSymbol('control', LINUX)).toBe('Super')
    expect(modifierSymbol('option', LINUX)).toBe('Alt')
    expect(modifierSymbol('alt', LINUX)).toBe('Alt')
    expect(modifierSymbol('shift', LINUX)).toBe('Shift')
  })

  it('calls the Control binding the Win key on Windows', () => {
    expect(modifierSymbol('control', WINDOWS)).toBe('Win')
    expect(modifierSymbol('command', WINDOWS)).toBe('Ctrl')
    expect(modifierSymbol('option', WINDOWS)).toBe('Alt')
  })

  it('returns the raw string for an unrecognized modifier', () => {
    expect(modifierSymbol('fn', MAC)).toBe('fn')
    expect(modifierSymbol('fn', LINUX)).toBe('fn')
  })
})

describe('keyDisplaySymbol', () => {
  it('maps every known special key to a glyph on macOS', () => {
    expect(keyDisplaySymbol('Space', MAC)).toBe('␣')
    expect(keyDisplaySymbol('Return', MAC)).toBe('⏎')
    expect(keyDisplaySymbol('Enter', MAC)).toBe('⏎')
    expect(keyDisplaySymbol('Delete', MAC)).toBe('⌫')
    expect(keyDisplaySymbol('Escape', MAC)).toBe('⎋')
    expect(keyDisplaySymbol('Tab', MAC)).toBe('⇥')
  })

  it('names the special keys off macOS', () => {
    expect(keyDisplaySymbol('Space', LINUX)).toBe('Space')
    expect(keyDisplaySymbol('Return', LINUX)).toBe('Enter')
    expect(keyDisplaySymbol('Delete', WINDOWS)).toBe('Backspace')
    expect(keyDisplaySymbol('Escape', LINUX)).toBe('Esc')
    expect(keyDisplaySymbol('Tab', WINDOWS)).toBe('Tab')
  })

  it('uppercases function keys F1 through F12 on every platform', () => {
    for (const platform of [MAC, LINUX, WINDOWS]) {
      expect(keyDisplaySymbol('f8', platform)).toBe('F8')
      expect(keyDisplaySymbol('F12', platform)).toBe('F12')
    }
  })

  it('uppercases any other single character or word', () => {
    expect(keyDisplaySymbol('a', MAC)).toBe('A')
    expect(keyDisplaySymbol('a', LINUX)).toBe('A')
  })
})

describe('getBindingCapSymbols', () => {
  it('renders two identical modifier symbols for a double-press binding', () => {
    const binding = { key: '', modifiers: [], enabled: true, isDoublePress: true, doublePressKey: 'option' }
    expect(getBindingCapSymbols(binding, MAC)).toEqual(['⌥', '⌥'])
    expect(getBindingCapSymbols(binding, LINUX)).toEqual(['Alt', 'Alt'])
  })

  it('renders modifiers followed by the key for a traditional binding', () => {
    const binding = { key: 'Space', modifiers: ['option'], enabled: true, isDoublePress: false, doublePressKey: null }
    expect(getBindingCapSymbols(binding, MAC)).toEqual(['⌥', '␣'])
    expect(getBindingCapSymbols(binding, LINUX)).toEqual(['Alt', 'Space'])
  })

  it('shows the Linux default for the agent task as Alt, Shift and Space', () => {
    const binding = { key: 'Space', modifiers: ['option', 'shift'], enabled: true, isDoublePress: false, doublePressKey: null }
    expect(getBindingCapSymbols(binding, LINUX)).toEqual(['Alt', 'Shift', 'Space'])
  })

  it('renders no key cap for an empty, non-double-press binding', () => {
    const binding = { key: '', modifiers: [], enabled: false, isDoublePress: false, doublePressKey: null }
    expect(getBindingCapSymbols(binding, MAC)).toEqual([])
    expect(getBindingCapSymbols(binding, LINUX)).toEqual([])
  })
})
