// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/bridge', () => ({
  openFile: vi.fn(),
  openContainingFolder: vi.fn(),
  openFilePreviewWindow: vi.fn(),
}));

import { FilesDisplay } from './ResultAttachments';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ROW_STRIDE = 26;
const ROW_HEIGHT = 20;

let container: HTMLDivElement;
let root: Root;
let contentHeight = 0;

const createdFiles = (count: number) => Array.from({ length: count }, (_, index) => ({
  name: `file-${index}.txt`,
  path: `/Users/example/file-${index}.txt`,
  operation: 'create',
}));
const readFiles = (count: number) => Array.from({ length: count }, (_, index) => ({
  name: `ref-${index}.pdf`,
  path: `/Users/example/ref-${index}.pdf`,
  operation: 'read',
}));

function render(files: ReturnType<typeof createdFiles>) {
  contentHeight = (files.length - 1) * ROW_STRIDE + ROW_HEIGHT;
  act(() => { root.render(<FilesDisplay files={files} resultText="" />); });
}

const frame = () => container.querySelector('.basil-expandable-list__frame');
const items = () => Array.from(container.querySelectorAll<HTMLElement>('.result-files__items > *'));
const toggle = () => container.querySelector<HTMLButtonElement>('.basil-expandable-list__toggle');

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  // Every direct child of the list is a row of ROW_HEIGHT, placed ROW_STRIDE apart.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function mockRect(this: Element) {
    const parent = this.parentElement;
    const isRow = parent?.classList.contains('result-files__items') ?? false;
    const index = isRow ? Array.from(parent!.children).indexOf(this) : 0;
    const top = isRow ? index * ROW_STRIDE : 0;
    const bottom = isRow ? top + ROW_HEIGHT : contentHeight;
    return { top, bottom, left: 0, right: 80, width: 80, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => contentHeight });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FilesDisplay collapsing', () => {
  it('leaves two files whole, with no fade and no toggle', () => {
    render(createdFiles(2));
    expect(toggle()).toBeNull();
    expect(frame()?.classList.contains('is-fading')).toBe(false);
  });

  it('collapses three files to two that fade out, and hides the rest from interaction', () => {
    render(createdFiles(3));
    expect(toggle()?.textContent).toBe('Show all 3 files');
    expect(frame()?.classList.contains('is-collapsed')).toBe(true);
    expect(frame()?.classList.contains('is-fading')).toBe(true);
    expect(items().map(item => item.hasAttribute('inert'))).toEqual([false, false, true]);
  });

  it('keeps the Retrieved label with its first file, so the label is never the last thing visible', () => {
    render([...createdFiles(1), ...readFiles(3)] as ReturnType<typeof createdFiles>);

    expect(items()).toHaveLength(4);
    expect(items()[1].querySelector('.result-files__retrieved-label')?.textContent).toBe('Retrieved');
    expect(items()[1].querySelector('.result-file-row')?.textContent).toContain('Retrieved: ref-0.pdf');
    expect(items().map(item => item.hasAttribute('inert'))).toEqual([false, false, true, true]);
  });

  it('expands to every file and drops the fade when Show all is pressed, then folds back', () => {
    render(createdFiles(5));

    act(() => { toggle()!.click(); });
    expect(toggle()?.textContent).toBe('Show fewer');
    expect(frame()?.classList.contains('is-fading')).toBe(false);
    expect(items().every(item => !item.hasAttribute('inert'))).toBe(true);

    act(() => { toggle()!.click(); });
    expect(toggle()?.textContent).toBe('Show all 5 files');
    expect(frame()?.classList.contains('is-fading')).toBe(true);
  });
});
