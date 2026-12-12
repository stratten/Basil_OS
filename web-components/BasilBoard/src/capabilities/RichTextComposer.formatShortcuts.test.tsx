import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCollapseShortcut } from '../../../shared/disclosure/useCollapseShortcut';
import RichTextComposer from '../../../shared/text/RichTextComposer';

function renderComposer() {
  const editorRef = createRef<HTMLDivElement>();
  const onDraftChange = vi.fn();
  const onHtmlChange = vi.fn();
  const onSubmit = vi.fn();
  render(
    <RichTextComposer
      editorRef={editorRef}
      disabled={false}
      placeholder="Write a message"
      submitDisabled={false}
      onDraftChange={onDraftChange}
      onHtmlChange={onHtmlChange}
      onSubmit={onSubmit}
    />,
  );
  return { editor: screen.getByRole('textbox', { name: 'Message' }), onDraftChange, onHtmlChange, onSubmit };
}

function renderComposerElement() {
  return (
    <RichTextComposer
      editorRef={createRef<HTMLDivElement>()}
      disabled={false}
      placeholder="Write a message"
      submitDisabled={false}
      onDraftChange={vi.fn()}
      onHtmlChange={vi.fn()}
      onSubmit={vi.fn()}
    />
  );
}

function selectAllText(editor: HTMLElement): void {
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RichTextComposer formatting shortcuts', () => {
  it.each([
    ['Command-B', { key: 'b' }, ['bold', false, undefined]],
    ['Command-I', { key: 'i' }, ['italic', false, undefined]],
    ['Command-U', { key: 'u' }, ['underline', false, undefined]],
    ['Command-B with caps lock on', { key: 'B' }, ['bold', false, undefined]],
    ['Command-Shift-8', { key: '*', code: 'Digit8', shiftKey: true }, ['insertUnorderedList', false, undefined]],
    ['Command-Shift-7', { key: '&', code: 'Digit7', shiftKey: true }, ['insertOrderedList', false, undefined]],
    ['Command-Backslash', { key: '\\', code: 'Backslash' }, ['removeFormat', false]],
  ])('%s runs the matching toolbar command and is not typed into the text', (_label, init, expectedCall) => {
    const { editor, onDraftChange } = renderComposer();
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand as typeof document.execCommand;
    editor.textContent = 'Some text';
    selectAllText(editor);

    const notPrevented = fireEvent.keyDown(editor, { metaKey: true, ...init });

    expect(notPrevented).toBe(false);
    expect(execCommand).toHaveBeenCalledWith(...expectedCall);
    expect(onDraftChange).toHaveBeenCalled();
  });

  it('Command-Shift-E wraps the selected text in inline code, as the toolbar button does', () => {
    const { editor, onHtmlChange } = renderComposer();
    editor.textContent = 'run this';
    editor.focus();
    const range = document.createRange();
    range.setStart(editor.firstChild!, 4);
    range.setEnd(editor.firstChild!, 8);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    const notPrevented = fireEvent.keyDown(editor, { key: 'E', metaKey: true, shiftKey: true });

    expect(notPrevented).toBe(false);
    expect(editor.innerHTML).toBe('run <code>this</code>');
    expect(onHtmlChange).toHaveBeenLastCalledWith('run <code>this</code>');
  });

  it('Command-Shift-E with nothing selected changes nothing but is still not typed', () => {
    const { editor } = renderComposer();
    editor.textContent = 'run this';
    editor.focus();
    const range = document.createRange();
    range.setStart(editor.firstChild!, 3);
    range.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    const notPrevented = fireEvent.keyDown(editor, { key: 'E', metaKey: true, shiftKey: true });

    expect(notPrevented).toBe(false);
    expect(editor.innerHTML).toBe('run this');
  });

  it('leaves plain Command-E alone so it can collapse the window, and it does with the caret in the editor', () => {
    const toggle = vi.fn();
    function Harness() {
      useCollapseShortcut(toggle);
      return renderComposerElement();
    }
    const view = render(<Harness />);
    const editor = view.getByRole('textbox', { name: 'Message' });
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand as typeof document.execCommand;
    editor.textContent = 'run this';
    selectAllText(editor);

    fireEvent.keyDown(editor, { key: 'e', metaKey: true });

    expect(toggle).toHaveBeenCalledTimes(1);
    expect(execCommand).not.toHaveBeenCalled();
    expect(editor.innerHTML).toBe('run this');
  });

  it('does not collapse the window on Command-Shift-E, which belongs to inline code', () => {
    const toggle = vi.fn();
    function Harness() {
      useCollapseShortcut(toggle);
      return renderComposerElement();
    }
    const view = render(<Harness />);
    const editor = view.getByRole('textbox', { name: 'Message' });
    editor.textContent = 'run this';
    selectAllText(editor);

    fireEvent.keyDown(editor, { key: 'E', metaKey: true, shiftKey: true });

    expect(toggle).not.toHaveBeenCalled();
  });

  it('Command-Option-C turns the line into a code block and turns it back', () => {
    const { editor } = renderComposer();
    editor.textContent = 'const a = 1;';
    selectAllText(editor);

    expect(fireEvent.keyDown(editor, { key: 'ç', code: 'KeyC', metaKey: true, altKey: true })).toBe(false);
    expect(editor.querySelector('pre')).not.toBeNull();

    expect(fireEvent.keyDown(editor, { key: 'ç', code: 'KeyC', metaKey: true, altKey: true })).toBe(false);
    expect(editor.querySelector('pre')).toBeNull();
  });

  it.each([
    ['the letter without Command', { key: 'b' }],
    ['Control instead of Command', { key: 'b', ctrlKey: true }],
    ['Command-Shift-B', { key: 'B', metaKey: true, shiftKey: true }],
    ['Command-Option-I', { key: 'i', metaKey: true, altKey: true }],
    ['Command-Shift-9', { key: '(', code: 'Digit9', metaKey: true, shiftKey: true }],
    ['Command-8 without Shift', { key: '8', code: 'Digit8', metaKey: true }],
    ['Command-Option-Shift-C', { key: 'C', code: 'KeyC', metaKey: true, altKey: true, shiftKey: true }],
    ['Command-Shift-Backslash', { key: '|', code: 'Backslash', metaKey: true, shiftKey: true }],
    ['Command-K', { key: 'k', metaKey: true }],
  ])('leaves %s alone', (_label, init) => {
    const { editor } = renderComposer();
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand as typeof document.execCommand;
    editor.textContent = 'Some text';
    selectAllText(editor);

    const notPrevented = fireEvent.keyDown(editor, init);

    expect(notPrevented).toBe(true);
    expect(execCommand).not.toHaveBeenCalled();
    expect(editor.innerHTML).toBe('Some text');
  });

  it('does not act on keys pressed while an input method is composing', () => {
    const { editor } = renderComposer();
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand as typeof document.execCommand;
    editor.textContent = 'Some text';
    selectAllText(editor);

    fireEvent.keyDown(editor, { key: 'b', metaKey: true, isComposing: true });

    expect(execCommand).not.toHaveBeenCalled();
  });

  it('still sends on Command-Return', () => {
    const { editor, onSubmit } = renderComposer();

    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });

    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('shows each shortcut in its button tooltip while the accessible name stays the same', () => {
    renderComposer();
    const expected: Record<string, string> = {
      Bold: 'Bold (⌘B)',
      Italic: 'Italic (⌘I)',
      Underline: 'Underline (⌘U)',
      'Inline code': 'Inline code (⌘⇧E)',
      'Code block': 'Code block (⌘⌥C)',
      'Bullet list': 'Bullet list (⌘⇧8)',
      'Numbered list': 'Numbered list (⌘⇧7)',
      'Clear formatting': 'Clear formatting (⌘\\)',
    };
    for (const [name, title] of Object.entries(expected)) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('title', title);
    }
  });
});
