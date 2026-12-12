// Tab and Shift-Tab in the message box change how deeply the current bullet or numbered item is nested. Outside a list they are left alone so Tab still moves focus on to the next control.

// Seven levels is far deeper than a follow-up needs; past it Tab does nothing instead of squeezing the text against the edge.
export const MAX_LIST_DEPTH = 7;

export type ListTabAction = 'indent' | 'outdent' | 'none';

/** The list item the selection starts in, or null when it is not in a list item inside the editor. */
export function selectionListItem(editor: HTMLElement, range: Range): HTMLElement | null {
  const start = range.startContainer;
  const element = start.nodeType === Node.ELEMENT_NODE ? (start as Element) : start.parentElement;
  const item = element?.closest('li') ?? null;
  return item && editor.contains(item) ? (item as HTMLElement) : null;
}

/** How many lists enclose the item, counting only lists inside the editor. */
export function listDepth(editor: HTMLElement, item: HTMLElement): number {
  let depth = 0;
  for (let node: Element | null = item.parentElement; node && node !== editor; node = node.parentElement) {
    if (node.tagName === 'UL' || node.tagName === 'OL') depth += 1;
  }
  return depth;
}

/**
 * What Tab (or Shift-Tab when `shift` is true) does to the item.
 * An item can move in one level only when something comes before it at its own level to nest under, and only while the nesting stays within the limit. Shift-Tab always moves an item out a level; from the top level it leaves the list.
 */
export function listTabAction(editor: HTMLElement, item: HTMLElement, shift: boolean): ListTabAction {
  if (shift) return 'outdent';
  if (!item.previousElementSibling) return 'none';
  return listDepth(editor, item) < MAX_LIST_DEPTH ? 'indent' : 'none';
}
