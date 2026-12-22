import { createContext, useContext } from 'react'
import { hotkeyKeyLabel, hotkeyModifierLabel, isWindowsPlatform } from '@shared/input/hotkeyKeyLabels'
import { isMacPlatform } from '@shared/input/platformShortcuts'
import { modifierWord } from './platformText'
import type { HotkeyId, HotkeyInfo, HotkeyMap } from './types'

/** The keycap text for a modifier chord, such as "⌥␣" on a Mac and "Alt+Shift+Space" elsewhere. */
function chordDisplay(modifiers: string[], key: string): string {
  const mac = isMacPlatform()
  const parts = [...modifiers.map(modifier => hotkeyModifierLabel(modifier)), hotkeyKeyLabel(key)]
  return parts.join(mac ? '' : '+')
}

/** A double-tap reads "⌘⌘" on a Mac and "Ctrl Ctrl" elsewhere. */
function doubleTapDisplay(modifier: string): string {
  const label = hotkeyModifierLabel(modifier)
  return `${label}${isMacPlatform() ? '' : ' '}${label}`
}

/** What the guide shows until the app reports the user's saved hotkeys, and for any hotkey the app does not report. These mirror the app's shipped defaults on this platform: Option-Space is taken by the desktop on Linux, so Paprika ships as Alt+Shift+Space there. */
export function defaultHotkeys(): Record<HotkeyId, HotkeyInfo> {
  const linux = !isMacPlatform() && !isWindowsPlatform()
  return {
    transcription: { display: doubleTapDisplay('command'), enabled: true, isDoublePress: true, doublePressKey: 'command' },
    assistantSession: { display: doubleTapDisplay('option'), enabled: true, isDoublePress: true, doublePressKey: 'option' },
    agentTask: { display: chordDisplay(linux ? ['option', 'shift'] : ['option'], 'space'), enabled: true, isDoublePress: false },
    conversation: { display: 'F8', enabled: true, isDoublePress: false },
  }
}

export const HotkeysContext = createContext<HotkeyMap>({})

export function resolveHotkey(map: HotkeyMap, id: HotkeyId): HotkeyInfo {
  return map[id] ?? defaultHotkeys()[id]
}

export function useHotkey(id: HotkeyId): HotkeyInfo {
  return resolveHotkey(useContext(HotkeysContext), id)
}

/** The keycaps as written in the guide. The app's Space glyph becomes the word, which reads better in running text. */
export function hotkeyKeys(info: HotkeyInfo): string {
  return info.display.replace('␣', 'Space')
}

/** The keys with the gesture spelled out when it is a double-tap, such as "⌥⌥ (double-tap Option)". */
export function hotkeyPhrase(info: HotkeyInfo): string {
  const keys = hotkeyKeys(info)
  if (!info.isDoublePress) return keys
  const modifier = info.doublePressKey ? modifierWord(info.doublePressKey) : undefined
  return modifier ? `${keys} (double-tap ${modifier})` : keys
}

/** Inline keycaps for a hotkey, followed by a note when the user has turned that hotkey off. */
export function Hotkey({ id, spellOutGesture = false }: { id: HotkeyId; spellOutGesture?: boolean }) {
  const info = useHotkey(id)
  return (
    <>
      <kbd className="pug-hotkey">{spellOutGesture ? hotkeyPhrase(info) : hotkeyKeys(info)}</kbd>
      {!info.enabled && <span className="pug-hotkey-off"> (currently turned off in Settings → Hotkeys)</span>}
    </>
  )
}
