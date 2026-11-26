import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RichTextComposer from '../../../shared/text/RichTextComposer';

function renderComposer() {
  const editorRef = createRef<HTMLDivElement>();
  const onDraftChange = vi.fn();
  const onHtmlChange = vi.fn();
  render(
    <RichTextComposer
      editorRef={editorRef}
      disabled={false}
      placeholder="Write a message"
      submitDisabled={false}
      onDraftChange={onDraftChange}
      onHtmlChange={onHtmlChange}
      onSubmit={vi.fn()}
    />,
  );
  return { editor: screen.getByRole('textbox', { name: 'Message' }), onDraftChange, onHtmlChange };
}

function typeMarkerThenCaret(editor: HTMLElement, marker: string): void {
  editor.textContent = marker;
  const range = document.createRange();
  range.setStart(editor.firstChild!, marker.length);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

// jsdom has no editing commands, so this stands in for the browser: it deletes the selection and wraps the caret's line in the requested list.
function stubEditingCommands(editor: HTMLElement, results: Record<string, boolean> = {}) {
  const calls: string[] = [];
  document.execCommand = vi.fn((command: string, _showUi?: boolean, value?: string) => {
    calls.push(command);
    const succeeds = results[command] ?? true;
    if (!succeeds) return false;
    if (command === 'delete') window.getSelection()!.getRangeAt(0).deleteContents();
    if (command === 'insertUnorderedList' || command === 'insertOrderedList') {
      const list = document.createElement(command === 'insertUnorderedList' ? 'ul' : 'ol');
      const item = document.createElement('li');
      item.append(document.createElement('br'));
      list.append(item);
      editor.replaceChildren(list);
    }
    if (command === 'insertText') editor.insertBefore(document.createTextNode(value ?? ''), editor.firstChild);
    return true;
  }) as typeof document.execCommand;
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RichTextComposer list shortcuts', () => {
  it.each([
    ['*', 'insertUnorderedList', 'UL'],
    ['-', 'insertUnorderedList', 'UL'],
    ['1.', 'insertOrderedList', 'OL'],
  ])('turns "%s" then Space into a list and swallows the space', (marker, command, tag) => {
    const { editor, onDraftChange, onHtmlChange } = renderComposer();
    const calls = stubEditingCommands(editor);
    typeMarkerThenCaret(editor, marker);

    const notPrevented = fireEvent.keyDown(editor, { key: ' ' });

    expect(notPrevented).toBe(false);
    expect(calls).toEqual(['delete', command]);
    expect(editor.firstElementChild?.tagName).toBe(tag);
    expect(onHtmlChange).toHaveBeenLastCalledWith(`<${tag.toLowerCase()}><li><br></li></${tag.toLowerCase()}>`);
    expect(onDraftChange).toHaveBeenCalled();
  });

  it('lets the space type normally when the browser refuses the list, with the marker put back', () => {
    const { editor } = renderComposer();
    const calls = stubEditingCommands(editor, { insertUnorderedList: false });
    typeMarkerThenCaret(editor, '*');

    const notPrevented = fireEvent.keyDown(editor, { key: ' ' });

    expect(notPrevented).toBe(true);
    expect(calls).toEqual(['delete', 'insertUnorderedList', 'insertText']);
    expect(editor.textContent).toBe('*');
  });

  it.each([
    ['plain text', 'hello', {}],
    ['a modified space', '*', { shiftKey: true }],
    ['a command space', '*', { metaKey: true }],
    ['another key', '*', { key: 'a' }],
  ])('does nothing for %s', (_label, text, keyInit) => {
    const { editor } = renderComposer();
    const calls = stubEditingCommands(editor);
    typeMarkerThenCaret(editor, text);

    const notPrevented = fireEvent.keyDown(editor, { key: ' ', ...keyInit });

    expect(notPrevented).toBe(true);
    expect(calls).toEqual([]);
    expect(editor.textContent).toBe(text);
  });

  it('leaves "- " inside a code block as typed text', () => {
    const { editor } = renderComposer();
    const calls = stubEditingCommands(editor);
    editor.innerHTML = '<pre>-</pre>';
    const range = document.createRange();
    range.setStart(editor.querySelector('pre')!.firstChild!, 1);
    range.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    const notPrevented = fireEvent.keyDown(editor, { key: ' ' });

    expect(notPrevented).toBe(true);
    expect(calls).toEqual([]);
  });
});
