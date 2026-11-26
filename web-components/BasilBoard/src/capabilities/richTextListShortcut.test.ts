import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyListShortcut, listShortcutBeforeCaret } from '@shared/text/richTextListShortcut';

let editor: HTMLDivElement;

function caretAt(node: Node, offset: number): Range {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return range;
}

function editorWith(html: string): void {
  editor.innerHTML = html;
}

function firstText(selector: string): Text {
  return editor.querySelector(selector)!.firstChild as Text;
}

beforeEach(() => {
  editor = document.createElement('div');
  document.body.appendChild(editor);
});

afterEach(() => {
  editor.remove();
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

describe('listShortcutBeforeCaret', () => {
  it.each([
    ['*', 'unordered'],
    ['-', 'unordered'],
    ['1.', 'ordered'],
    ['12.', 'ordered'],
  ] as const)('recognizes %s typed at the start of a line', (typed, kind) => {
    editor.append(document.createTextNode(typed));
    const match = listShortcutBeforeCaret(editor, caretAt(editor.firstChild!, typed.length));
    expect(match?.kind).toBe(kind);
    expect(match?.markerText).toBe(typed);
    expect(match?.markerRange.toString()).toBe(typed);
  });

  it('recognizes a marker on the first line of a block and after a line break', () => {
    editorWith('<div>*</div>');
    expect(listShortcutBeforeCaret(editor, caretAt(firstText('div'), 1))?.kind).toBe('unordered');
    editorWith('first<br>1.');
    expect(listShortcutBeforeCaret(editor, caretAt(editor.lastChild!, 2))?.kind).toBe('ordered');
    editorWith('<div>earlier line</div><div>-</div>');
    expect(listShortcutBeforeCaret(editor, caretAt(editor.lastElementChild!.firstChild!, 1))?.kind).toBe('unordered');
  });

  it('still recognizes the marker when text follows the caret', () => {
    editor.append(document.createTextNode('*already typed'));
    expect(listShortcutBeforeCaret(editor, caretAt(editor.firstChild!, 1))?.markerText).toBe('*');
  });

  it.each([
    ['text before the marker', 'a *', 3],
    ['a double marker', '**', 2],
    ['a marker with no period', '12', 2],
    ['four digits', '1234.', 5],
    ['a marker with a letter', 'a.', 2],
    ['a period alone', '.', 1],
    ['a plus sign', '+', 1],
    ['a caret before the marker ends', '12.', 1],
  ])('ignores %s', (_label, text, offset) => {
    editor.append(document.createTextNode(text));
    expect(listShortcutBeforeCaret(editor, caretAt(editor.firstChild!, offset))).toBeNull();
  });

  it('ignores a selection that is not collapsed', () => {
    editor.append(document.createTextNode('*'));
    const range = document.createRange();
    range.setStart(editor.firstChild!, 0);
    range.setEnd(editor.firstChild!, 1);
    expect(listShortcutBeforeCaret(editor, range)).toBeNull();
  });

  it('ignores a marker that follows other inline content on its line', () => {
    editorWith('<b>bold</b>*');
    expect(listShortcutBeforeCaret(editor, caretAt(editor.lastChild!, 1))).toBeNull();
  });

  it('ignores lines already in a list, a code block or inline code', () => {
    editorWith('<ul><li>*</li></ul>');
    expect(listShortcutBeforeCaret(editor, caretAt(firstText('li'), 1))).toBeNull();
    editorWith('<ol><li>-</li></ol>');
    expect(listShortcutBeforeCaret(editor, caretAt(firstText('li'), 1))).toBeNull();
    editorWith('<pre>*</pre>');
    expect(listShortcutBeforeCaret(editor, caretAt(firstText('pre'), 1))).toBeNull();
    editorWith('<code>*</code>');
    expect(listShortcutBeforeCaret(editor, caretAt(firstText('code'), 1))).toBeNull();
  });

  it('ignores a caret that is not in a text node or not in this editor', () => {
    editorWith('<div><br></div>');
    expect(listShortcutBeforeCaret(editor, caretAt(editor.firstElementChild!, 0))).toBeNull();
    const outside = document.createElement('div');
    outside.textContent = '*';
    document.body.appendChild(outside);
    expect(listShortcutBeforeCaret(editor, caretAt(outside.firstChild!, 1))).toBeNull();
    outside.remove();
  });
});

describe('applyListShortcut', () => {
  function stubCommands(results: Record<string, boolean> = {}) {
    const calls: string[] = [];
    document.execCommand = vi.fn((command: string) => {
      calls.push(command);
      const succeeds = results[command] ?? true;
      if (command === 'delete' && succeeds) window.getSelection()!.getRangeAt(0).deleteContents();
      return succeeds;
    }) as typeof document.execCommand;
    return calls;
  }

  function match(typed: string) {
    editor.append(document.createTextNode(typed));
    return listShortcutBeforeCaret(editor, caretAt(editor.firstChild!, typed.length))!;
  }

  it('deletes the marker and asks for a bullet list', () => {
    const calls = stubCommands();
    expect(applyListShortcut(match('*'))).toBe(true);
    expect(calls).toEqual(['delete', 'insertUnorderedList']);
    expect(editor.textContent).toBe('');
  });

  it('asks for a numbered list whatever number was typed', () => {
    const calls = stubCommands();
    expect(applyListShortcut(match('7.'))).toBe(true);
    expect(calls).toEqual(['delete', 'insertOrderedList']);
  });

  it('puts the marker back when the list command is refused', () => {
    const calls = stubCommands({ insertUnorderedList: false });
    expect(applyListShortcut(match('-'))).toBe(false);
    expect(calls).toEqual(['delete', 'insertUnorderedList', 'insertText']);
    expect(document.execCommand).toHaveBeenLastCalledWith('insertText', false, '-');
  });

  it('leaves the caret after the marker when the delete is refused', () => {
    const calls = stubCommands({ delete: false });
    expect(applyListShortcut(match('1.'))).toBe(false);
    expect(calls).toEqual(['delete']);
    const selection = window.getSelection()!;
    expect(selection.isCollapsed).toBe(true);
    expect(selection.anchorNode).toBe(editor.firstChild);
    expect(selection.anchorOffset).toBe(2);
  });
});
