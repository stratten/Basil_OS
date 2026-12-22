import { hotkeyModifierLabel } from '@shared/input/hotkeyKeyLabels'
import { isMacPlatform } from '@shared/input/platformShortcuts'

/** What the guide calls the person's machine: only a Mac is called a Mac. */
export function machineName(platform?: string): string {
  return isMacPlatform(platform) ? 'Mac' : 'computer'
}

/** The keycap and the spoken name of Basil's primary-modifier shortcuts: Command on a Mac, Control elsewhere. */
export function primaryShortcut(key: 'E' | 'Return', platform?: string): { keycap: string; spoken: string } {
  if (isMacPlatform(platform)) return key === 'E' ? { keycap: '⌘E', spoken: 'Command-E' } : { keycap: '⌘↵', spoken: 'Command-Return' }
  return key === 'E' ? { keycap: 'Ctrl+E', spoken: 'Control-E' } : { keycap: 'Ctrl+Enter', spoken: 'Control-Enter' }
}

/** The word for a modifier in running text, such as "double-tap Option" on a Mac and "double-tap Alt" elsewhere. */
export function modifierWord(modifier: string, platform?: string): string {
  if (isMacPlatform(platform)) {
    switch (modifier.toLowerCase()) {
      case 'command':
      case 'cmd':
        return 'Command'
      case 'option':
      case 'alt':
        return 'Option'
      case 'control':
      case 'ctrl':
        return 'Control'
      case 'shift':
        return 'Shift'
      default:
        return modifier
    }
  }
  const label = hotkeyModifierLabel(modifier, platform)
  return label === 'Ctrl' ? 'Control' : label
}
