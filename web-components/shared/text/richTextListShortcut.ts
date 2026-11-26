export type ListShortcutKind = 'unordered' | 'ordered';

export interface ListShortcutMatch {
  kind: ListShortcutKind;
  /** The typed marker, such as "*" or "12.", so it can be put back if the list command is refused. */
  markerText: string;
  markerRange: Range;
}

const BULLET_MARKER = /^[*-]$/;
const NUMBER_MARKER = /^\d{1,3}\.$/;
const LINE_BLOCK_TAGS = new Set(['DIV', 'P']);
const NO_SHORTCUT_ANCESTOR_TAGS = new Set(['LI', 'UL', 'OL', 'PRE', 'CODE']);

function markerKind(typed: string): ListShortcutKind | null {
  if (BULLET_MARKER.test(typed)) return 'unordered';
  if (NUMBER_MARKER.test(typed)) return 'ordered';
  return null;
}

// True when nothing but a line break, the start of the editor, or the start of the enclosing line block comes before the node on its line.
function startsLine(node: Node, editor: HTMLElement): boolean {
  let current: Node = node;
  while (current !== editor) {
    const previous = current.previousSibling;
    if (previous) return previous.nodeName === 'BR';
    const parent: Node | null = current.parentNode;
    if (!parent || parent === editor || LINE_BLOCK_TAGS.has(parent.nodeName)) return true;
    current = parent;
  }
  return true;
}

function insideNoShortcutElement(node: Node, editor: HTMLElement): boolean {
  let current: Node | null = node.parentNode;
  while (current && current !== editor) {
    if (NO_SHORTCUT_ANCESTOR_TAGS.has(current.nodeName)) return true;
    current = current.parentNode;
  }
  return false;
}

/**
 * Finds a Markdown-style list marker typed at the start of the caret's line, so pressing Space can turn the line into a list.
 *
 * Only a bare "*" or "-" (bullets) or one to three digits and a period (numbered) count, and only when the caret sits directly after it. Lines already in a list, a code block or inline code are left alone, so typing "- " there stays literal.
 */
export function listShortcutBeforeCaret(editor: HTMLElement, caret: Range): ListShortcutMatch | null {
  if (!caret.collapsed) return null;
  const node = caret.startContainer;
  if (node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return null;
  const markerText = (node.textContent ?? '').slice(0, caret.startOffset);
  const kind = markerKind(markerText);
  if (!kind || !startsLine(node, editor) || insideNoShortcutElement(node, editor)) return null;
  const markerRange = document.createRange();
  markerRange.setStart(node, 0);
  markerRange.setEnd(node, caret.startOffset);
  return { kind, markerText, markerRange };
}

/**
 * Removes the typed marker and turns its line into a bullet or numbered list with the browser's own list command, so undo keeps working.
 *
 * The typed number is ignored: the editor's Markdown always numbers a list from 1, and a list that showed another start would not match what is sent. Returns false, with the marker restored, when the browser refuses, so the caller can let the space be typed normally.
 */
export function applyListShortcut(match: ListShortcutMatch): boolean {
  const selection = window.getSelection();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(match.markerRange);
  if (!document.execCommand('delete')) {
    selection.collapseToEnd();
    return false;
  }
  const command = match.kind === 'unordered' ? 'insertUnorderedList' : 'insertOrderedList';
  if (document.execCommand(command)) return true;
  document.execCommand('insertText', false, match.markerText);
  return false;
}
