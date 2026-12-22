import type { HotkeyBindingSnapshot } from '@/services/api'
import { isMacPlatform } from '@shared/input/platformShortcuts'
import { hotkeyKeyLabel, hotkeyModifierLabel } from '@shared/input/hotkeyKeyLabels'

// The rows the Hotkeys settings page shows, in the same order, with the plain-language job of each.
export const SETUP_HOTKEY_ROWS: ReadonlyArray<{ id: string; title: string; purpose: string }> = [
  { id: 'assistant_session', title: 'Dill, quick assist', purpose: 'Ask for help drafting, summarizing or finding words in the moment.' },
  { id: 'agent_task', title: 'Paprika, agent tasks', purpose: 'Hand Basil a task to work through.' },
  { id: 'transcribe_audio', title: 'Transcribe audio', purpose: 'Dictate text wherever you are typing.' },
  { id: 'conversation_toggle', title: 'Toggle conversation', purpose: 'Start or stop recording a conversation.' },
  { id: 'home_board_toggle', title: 'Open Basil Home', purpose: 'Show or hide the Basil Home board.' },
]

/** The keys of a binding as a short, readable string, for example "⌥␣" or "⌘⌘ (press twice)" on a Mac and "Alt+Space" or "Ctrl Ctrl (press twice)" elsewhere. Returns null when the binding is off or empty. The platform is the web view's unless a test passes one. */
export function describeHotkeyBinding(binding: HotkeyBindingSnapshot | undefined, platform?: string): string | null {
  if (!binding || !binding.enabled) return null
  const mac = isMacPlatform(platform)
  if (binding.is_double_press && binding.double_press_key) {
    const symbol = hotkeyModifierLabel(binding.double_press_key, platform)
    return `${symbol}${mac ? '' : ' '}${symbol} (press twice)`
  }
  if (!binding.key) return null
  const parts = binding.modifiers.map(modifier => hotkeyModifierLabel(modifier, platform))
  parts.push(binding.key.toLowerCase() === 'space' ? hotkeyKeyLabel('space', platform) : binding.key.toUpperCase())
  return parts.join(mac ? '' : '+')
}
