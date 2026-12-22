// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultHotkeys, hotkeyPhrase } from './hotkeys'
import { machineName, modifierWord, primaryShortcut } from './platformText'

const MAC = 'MacIntel'
const LINUX = 'Linux x86_64'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('platform text', () => {
  it('calls only a Mac a Mac', () => {
    expect(machineName(MAC)).toBe('Mac')
    expect(machineName(LINUX)).toBe('computer')
  })

  it('names the primary-modifier shortcuts for the platform', () => {
    expect(primaryShortcut('E', MAC)).toEqual({ keycap: '⌘E', spoken: 'Command-E' })
    expect(primaryShortcut('Return', MAC)).toEqual({ keycap: '⌘↵', spoken: 'Command-Return' })
    expect(primaryShortcut('E', LINUX)).toEqual({ keycap: 'Ctrl+E', spoken: 'Control-E' })
    expect(primaryShortcut('Return', LINUX)).toEqual({ keycap: 'Ctrl+Enter', spoken: 'Control-Enter' })
  })

  it('names a modifier the way the platform labels it', () => {
    expect(['command', 'option', 'control'].map((modifier) => modifierWord(modifier, MAC))).toEqual(['Command', 'Option', 'Control'])
    expect(['command', 'option', 'control'].map((modifier) => modifierWord(modifier, LINUX))).toEqual(['Control', 'Alt', 'Super'])
  })

  it('ships Alt+Shift+Space for Paprika on Linux and Option-Space on a Mac', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(MAC)
    expect(defaultHotkeys().agentTask.display).toBe('⌥␣')
    expect(hotkeyPhrase(defaultHotkeys().transcription)).toBe('⌘⌘ (double-tap Command)')
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(LINUX)
    expect(defaultHotkeys().agentTask.display).toBe('Alt+Shift+Space')
    expect(defaultHotkeys().transcription.display).toBe('Ctrl Ctrl')
    expect(hotkeyPhrase(defaultHotkeys().transcription)).toBe('Ctrl Ctrl (double-tap Control)')
  })
})
