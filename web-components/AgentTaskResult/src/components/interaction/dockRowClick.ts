import type { MouseEvent } from 'react';

/** Whether a click on a docked row should bring the full approval or question back: anywhere on the row except a control inside it, such as Stop or the button that already restores it, and except the end of a text selection, so copying the summary does not pop the card open. */
export function isRowRestoreClick(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as Element | null;
  if (target?.closest('button, a, input, textarea, select')) return false;
  const selected = typeof window !== 'undefined' ? window.getSelection?.()?.toString() ?? '' : '';
  return selected.length === 0;
}
