import { hotkeyKeyLabel, hotkeyModifierLabel } from '@shared/input/hotkeyKeyLabels'
import type { HotkeyBinding } from '../../types'

/** A modifier's key cap: a macOS glyph on a Mac, the word the native helper binds it as elsewhere. */
export function modifierSymbol(modifier: string, platform?: string): string {
  return hotkeyModifierLabel(modifier, platform)
}

export function keyDisplaySymbol(key: string, platform?: string): string {
  return hotkeyKeyLabel(key, platform)
}

/** One symbol per key cap to render for a binding, in display order. */
export function getBindingCapSymbols(binding: HotkeyBinding, platform?: string): string[] {
  if (binding.isDoublePress && binding.doublePressKey) {
    const symbol = modifierSymbol(binding.doublePressKey, platform)
    return [symbol, symbol]
  }
  const symbols = binding.modifiers.map((modifier) => modifierSymbol(modifier, platform))
  if (binding.key) {
    symbols.push(keyDisplaySymbol(binding.key, platform))
  }
  return symbols
}

export function HotkeyKeyCap({ symbol }: { symbol: string }) {
  return <span className="hotkey-key-cap">{symbol}</span>
}
