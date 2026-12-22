import { doublePressDisplay, joinHotkeyDisplay, keyDisplay, modifierDisplay } from '../hotkeys/hotkeyDisplayText';
import type { BackendHotkeyBinding } from '../hotkeys/hotkeySync';

export interface TranscriptionTextReplacementRule {
  source: string;
  replacement: string;
}

/** ICU's `\w`, which `NSRegularExpression` uses; JavaScript's `\w` is ASCII only. */
const WORD_CHARACTER = '[\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}]';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Port of `TranscriptionOutputTextNormalizer.apply`: whole-phrase, case-insensitive replacements, longest source first, with any run of whitespace matching the spaces in a source. */
export function applyTextReplacements(text: string, rules: TranscriptionTextReplacementRule[]): string {
  if (!text || rules.length === 0) return text;
  const ordered = rules
    .map((rule, offset) => ({ rule, offset }))
    .sort((left, right) => {
      const lengthDifference = [...right.rule.source].length - [...left.rule.source].length;
      return lengthDifference !== 0 ? lengthDifference : left.offset - right.offset;
    });

  const alternatives: string[] = [];
  const replacements: string[] = [];
  for (const { rule } of ordered) {
    const words = rule.source.split(' ').filter((word) => word.length > 0);
    if (words.length === 0) continue;
    alternatives.push(`(${words.map(escapeRegExp).join('\\s+')})`);
    replacements.push(rule.replacement);
  }
  if (alternatives.length === 0) return text;

  const pattern = new RegExp(`(?<!${WORD_CHARACTER})(?:${alternatives.join('|')})(?!${WORD_CHARACTER})`, 'giu');
  return text.replace(pattern, (match, ...groups: unknown[]) => {
    const index = groups.slice(0, replacements.length).findIndex((group) => group !== undefined);
    return index >= 0 ? replacements[index] : match;
  });
}

export function parseTextReplacementRules(raw: unknown): TranscriptionTextReplacementRule[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const { source, replacement } = entry as Record<string, unknown>;
    return typeof source === 'string' && typeof replacement === 'string' ? [{ source, replacement }] : [];
  });
}

/** The text Copy puts on the clipboard: trimmed, normalized, and followed by a space so it can be pasted mid-sentence. */
export function clipboardTextForTranscription(text: string, rules: TranscriptionTextReplacementRule[]): string {
  const normalized = applyTextReplacements(text.trim(), rules);
  return normalized ? `${normalized} ` : '';
}

/** `HotkeyBinding.displayString`: "⌥␣" or "⌘⌘" on macOS, "Alt+Space" or "Ctrl Ctrl" elsewhere. */
export function hotkeyDisplayString(binding: BackendHotkeyBinding | null | undefined, platform: NodeJS.Platform = process.platform): string | null {
  if (!binding) return null;
  if (binding.is_double_press && binding.double_press_key) return doublePressDisplay(binding.double_press_key, platform);
  const key = typeof binding.key === 'string' ? binding.key : '';
  const parts = (binding.modifiers ?? []).map((modifier) => modifierDisplay(modifier, platform));
  parts.push(keyDisplay(key, platform));
  return joinHotkeyDisplay(parts, platform);
}
