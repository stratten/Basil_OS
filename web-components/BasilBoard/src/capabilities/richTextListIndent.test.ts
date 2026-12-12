import { describe, expect, it } from 'vitest';
import { listDepth, listTabAction, MAX_LIST_DEPTH, selectionListItem } from '../../../shared/text/richTextListIndent';

function editorWith(html: string): HTMLElement {
  const editor = document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  editor.innerHTML = html;
  document.body.appendChild(editor);
  return editor;
}

function rangeIn(node: Node, offset = 0): Range {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  return range;
}

describe('selectionListItem', () => {
  it('finds the item from a caret in its text', () => {
    const editor = editorWith('<ul><li>one</li><li>two</li></ul>');
    const second = editor.querySelectorAll('li')[1];
    expect(selectionListItem(editor, rangeIn(second.firstChild!, 1))).toBe(second);
  });

  it('finds the item from a caret placed directly in the item element', () => {
    const editor = editorWith('<ol><li>one</li></ol>');
    const item = editor.querySelector('li')!;
    expect(selectionListItem(editor, rangeIn(item, 0))).toBe(item);
  });

  it('returns the innermost item for a nested list', () => {
    const editor = editorWith('<ul><li>one<ul><li>inner</li></ul></li></ul>');
    const inner = editor.querySelectorAll('li')[1];
    expect(selectionListItem(editor, rangeIn(inner.firstChild!, 2))).toBe(inner);
  });

  it('returns null outside a list', () => {
    const editor = editorWith('<div>plain</div><ul><li>one</li></ul>');
    expect(selectionListItem(editor, rangeIn(editor.querySelector('div')!.firstChild!, 1))).toBeNull();
  });

  it('ignores a list item that encloses the editor itself', () => {
    const outer = document.createElement('li');
    const editor = document.createElement('div');
    editor.textContent = 'text';
    outer.appendChild(editor);
    document.body.appendChild(outer);
    expect(selectionListItem(editor, rangeIn(editor.firstChild!, 1))).toBeNull();
  });
});

describe('listDepth', () => {
  it('counts the lists around the item and stops at the editor', () => {
    const editor = editorWith('<ul><li>a</li><ul><li>b</li><ol><li>c</li></ol></ul></ul>');
    const [a, b, c] = Array.from(editor.querySelectorAll('li'));
    expect(listDepth(editor, a)).toBe(1);
    expect(listDepth(editor, b)).toBe(2);
    expect(listDepth(editor, c)).toBe(3);
  });
});

describe('listTabAction', () => {
  it('does not indent the first item, because nothing comes before it to nest under', () => {
    const editor = editorWith('<ul><li>one</li><li>two</li></ul>');
    expect(listTabAction(editor, editor.querySelectorAll('li')[0], false)).toBe('none');
  });

  it('indents an item that has one before it', () => {
    const editor = editorWith('<ul><li>one</li><li>two</li></ul>');
    expect(listTabAction(editor, editor.querySelectorAll('li')[1], false)).toBe('indent');
  });

  it('indents an item that follows a nested list', () => {
    const editor = editorWith('<ul><li>one</li><ul><li>deeper</li></ul><li>two</li></ul>');
    expect(listTabAction(editor, editor.querySelectorAll('li')[2], false)).toBe('indent');
  });

  it('stops indenting at the depth limit but still outdents', () => {
    let html = '<li>a</li><li>deep</li>';
    for (let level = 1; level <= MAX_LIST_DEPTH; level += 1) html = `<ul>${html}</ul>`;
    const editor = editorWith(html);
    const deep = editor.querySelectorAll('li')[1];
    expect(listDepth(editor, deep)).toBe(MAX_LIST_DEPTH);
    expect(listTabAction(editor, deep, false)).toBe('none');
    expect(listTabAction(editor, deep, true)).toBe('outdent');
  });

  it('always outdents on Shift-Tab, including from the first item at the top level', () => {
    const editor = editorWith('<ol><li>one</li></ol>');
    expect(listTabAction(editor, editor.querySelector('li')!, true)).toBe('outdent');
  });
});
