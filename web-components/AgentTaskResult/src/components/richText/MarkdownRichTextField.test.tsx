// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MarkdownRichTextField from './MarkdownRichTextField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function editor(): HTMLElement {
  const element = container.querySelector<HTMLElement>('[role="textbox"][aria-label="Task"]')!;
  if (!Object.getOwnPropertyDescriptor(element, 'innerText')) {
    // jsdom has no innerText, which the composer reads in browsers.
    Object.defineProperty(element, 'innerText', { configurable: true, get: () => element.textContent ?? '' });
  }
  return element;
}

async function renderField(value: string, onChange: (markdown: string) => void) {
  await act(async () => {
    root.render(<MarkdownRichTextField value={value} onChange={onChange} placeholder="Task text" ariaLabel="Task" />);
  });
}

describe('MarkdownRichTextField', () => {
  it('shows the given Markdown as formatted text and has no send button', async () => {
    await renderField('Check **urgent** mail\n\n- one\n- two', vi.fn());

    expect(editor().querySelector('strong')?.textContent).toBe('urgent');
    expect(editor().querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelector('button[aria-label="Send"]')).toBeNull();
  });

  it('hands back Markdown when the person types, and leaves untouched text alone', async () => {
    const onChange = vi.fn();
    await renderField('Plain **text**', onChange);
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      editor().innerHTML = '<p>Typed <strong>bold</strong></p>';
      editor().dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledWith('Typed **bold**');
  });

  it('does not rewrite the box when the Markdown it handed back returns as the value', async () => {
    let current = '';
    const onChange = vi.fn((markdown: string) => { current = markdown; });
    await renderField(current, onChange);
    const element = editor();

    await act(async () => {
      element.innerHTML = '<p>Typed <em>text</em></p>';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const afterTyping = element.innerHTML;
    await renderField(current, onChange);

    expect(element.innerHTML).toBe(afterTyping);
  });

  it('replaces the box content when the parent supplies different text', async () => {
    const onChange = vi.fn();
    await renderField('First draft', onChange);

    await renderField('Filled in by the **smart prompt**', onChange);

    expect(editor().querySelector('strong')?.textContent).toBe('smart prompt');
    expect(editor().textContent).toBe('Filled in by the smart prompt');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('clears the box when the value becomes empty', async () => {
    await renderField('Something', vi.fn());
    await renderField('', vi.fn());

    expect(editor().textContent).toBe('');
  });
});
