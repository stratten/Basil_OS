// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { FindBar, type FindBarProps } from './FindBar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function mount(overrides: Partial<FindBarProps> = {}) {
  const props: FindBarProps = {
    query: '',
    onQueryChange: vi.fn(),
    matchCount: 0,
    index: 0,
    focusNonce: 0,
    onNext: vi.fn(),
    onPrevious: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = (next: Partial<FindBarProps> = {}) => act(() => { root.render(<FindBar {...props} {...next} />); });
  render();
  return {
    props,
    container,
    render,
    unmount: () => {
      act(() => { root.unmount(); });
      container.remove();
    },
  };
}

function press(input: HTMLElement, init: KeyboardEventInit) {
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
}

describe('FindBar', () => {
  it('shows no count until there is a query, then "No results" or the position', () => {
    const view = mount();
    expect(view.container.querySelector('.basil-find-bar__count')).toBeNull();
    view.render({ query: 'zzz', matchCount: 0 });
    expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('No results');
    view.render({ query: 'a', matchCount: 5, index: 1 });
    expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('2 of 5');
    view.unmount();
  });

  it('reports typing', () => {
    const view = mount();
    const input = view.container.querySelector('input')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(input, 'lisbon');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(view.props.onQueryChange).toHaveBeenCalledWith('lisbon');
    view.unmount();
  });

  it('steps with Enter and Shift-Enter and closes with Escape', () => {
    const view = mount({ query: 'a', matchCount: 2 });
    const input = view.container.querySelector('input')!;
    press(input, { key: 'Enter' });
    expect(view.props.onNext).toHaveBeenCalledTimes(1);
    press(input, { key: 'Enter', shiftKey: true });
    expect(view.props.onPrevious).toHaveBeenCalledTimes(1);
    press(input, { key: 'Escape' });
    expect(view.props.onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('disables stepping when there are no matches and enables it otherwise', () => {
    const view = mount({ query: 'a', matchCount: 0 });
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')?.disabled).toBe(true);
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="Previous match"]')?.disabled).toBe(true);
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="Close search"]')?.disabled).toBe(false);
    view.render({ matchCount: 2 });
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')?.disabled).toBe(false);
    view.unmount();
  });

  it('takes the focus when it opens and again when asked to re-focus', () => {
    const view = mount();
    const input = view.container.querySelector('input')!;
    expect(document.activeElement).toBe(input);
    act(() => { input.blur(); });
    expect(document.activeElement).not.toBe(input);
    view.render({ focusNonce: 1 });
    expect(document.activeElement).toBe(input);
    view.unmount();
  });
});
