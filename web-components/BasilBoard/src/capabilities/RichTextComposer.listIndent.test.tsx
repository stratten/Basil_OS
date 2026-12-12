import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RichTextComposer from '../../../shared/text/RichTextComposer';

function renderComposer(html: string) {
  const onDraftChange = vi.fn();
  const onHtmlChange = vi.fn();
  render(
    <RichTextComposer
      editorRef={createRef<HTMLDivElement>()}
      disabled={false}
      placeholder="Write a message"
      submitDisabled={false}
      onDraftChange={onDraftChange}
      onHtmlChange={onHtmlChange}
      onSubmit={vi.fn()}
    />,
  );
  const editor = screen.getByRole('textbox', { name: 'Message' });
  editor.innerHTML = html;
  const execCommand = vi.fn().mockReturnValue(true);
  document.execCommand = execCommand as typeof document.execCommand;
  return { editor, execCommand, onDraftChange, onHtmlChange };
}

function placeCaretInItem(editor: HTMLElement, index: number): void {
  editor.focus();
  const item = editor.querySelectorAll('li')[index];
  const range = document.createRange();
  range.setStart(item.firstChild!, 1);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RichTextComposer list indentation keys', () => {
  it('Tab on a later item nests it one level and is not typed or used to move focus', () => {
    const { editor, execCommand, onDraftChange, onHtmlChange } = renderComposer('<ul><li>one</li><li>two</li></ul>');
    placeCaretInItem(editor, 1);

    const notPrevented = fireEvent.keyDown(editor, { key: 'Tab' });

    expect(notPrevented).toBe(false);
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith('indent', false, undefined);
    expect(onDraftChange).toHaveBeenCalled();
    expect(onHtmlChange).toHaveBeenCalled();
  });

  it('Tab works the same in a numbered list', () => {
    const { editor, execCommand } = renderComposer('<ol><li>one</li><li>two</li></ol>');
    placeCaretInItem(editor, 1);

    expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(false);
    expect(execCommand).toHaveBeenCalledWith('indent', false, undefined);
  });

  it('Tab on the first item changes nothing and still keeps focus in the editor', () => {
    const { editor, execCommand } = renderComposer('<ul><li>one</li><li>two</li></ul>');
    placeCaretInItem(editor, 0);

    const notPrevented = fireEvent.keyDown(editor, { key: 'Tab' });

    expect(notPrevented).toBe(false);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('Shift-Tab brings an item back out a level', () => {
    const { editor, execCommand } = renderComposer('<ul><li>one<ul><li>inner</li></ul></li></ul>');
    placeCaretInItem(editor, 1);

    const notPrevented = fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });

    expect(notPrevented).toBe(false);
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith('outdent', false, undefined);
  });

  it('Tab outside a list is left alone so focus can move on', () => {
    const { editor, execCommand } = renderComposer('<div>plain</div><ul><li>one</li></ul>');
    editor.focus();
    const range = document.createRange();
    range.setStart(editor.querySelector('div')!.firstChild!, 2);
    range.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it.each([
    ['Control-Tab', { ctrlKey: true }],
    ['Option-Tab', { altKey: true }],
    ['Command-Tab', { metaKey: true }],
    ['Tab while an input method is composing', { isComposing: true }],
  ])('leaves %s alone inside a list', (_label, init) => {
    const { editor, execCommand } = renderComposer('<ul><li>one</li><li>two</li></ul>');
    placeCaretInItem(editor, 1);

    expect(fireEvent.keyDown(editor, { key: 'Tab', ...init })).toBe(true);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('does not run a Tab handler the host already handled', () => {
    const onKeyDown = vi.fn((event: { key: string; preventDefault: () => void }) => {
      if (event.key === 'Tab') event.preventDefault();
    });
    render(
      <RichTextComposer
        editorRef={createRef<HTMLDivElement>()}
        disabled={false}
        placeholder="Write a message"
        submitDisabled={false}
        onDraftChange={vi.fn()}
        onSubmit={vi.fn()}
        onKeyDown={onKeyDown}
      />,
    );
    const editor = screen.getByRole('textbox', { name: 'Message' });
    editor.innerHTML = '<ul><li>one</li><li>two</li></ul>';
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand as typeof document.execCommand;
    placeCaretInItem(editor, 1);

    fireEvent.keyDown(editor, { key: 'Tab' });

    expect(onKeyDown).toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
  });
});
