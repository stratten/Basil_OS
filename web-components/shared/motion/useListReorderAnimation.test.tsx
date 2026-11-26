// @vitest-environment jsdom

import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIST_GHOST_ATTRIBUTE, keysThatKeptOrder, useListReorderAnimation } from './useListReorderAnimation';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('keysThatKeptOrder', () => {
  it('keeps everything when nothing changed order', () => {
    expect([...keysThatKeptOrder(['a', 'b', 'c'], ['a', 'b', 'c'])].sort()).toEqual(['a', 'b', 'c']);
  });

  it('leaves out only the item that jumped over the others', () => {
    expect([...keysThatKeptOrder(['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a'])].sort()).toEqual(['b', 'c', 'd']);
    expect([...keysThatKeptOrder(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'])].sort()).toEqual(['a', 'b', 'c']);
  });

  it('ignores items that are new or gone', () => {
    expect([...keysThatKeptOrder(['a', 'b', 'c'], ['b', 'x', 'c'])].sort()).toEqual(['b', 'c']);
    expect([...keysThatKeptOrder([], ['a'])]).toEqual([]);
  });
});

describe('useListReorderAnimation', () => {
  let container: HTMLDivElement;
  let root: Root;
  let layout: Record<string, number>;
  let animate: ReturnType<typeof vi.fn>;
  let reduced = false;
  const finishers: Array<() => void> = [];

  let options: { maxSlidePx?: number; maxLeavingCopies?: number } = {};

  function List({ keys }: { keys: string[] }) {
    const ref = useRef<HTMLUListElement>(null);
    useListReorderAnimation(ref, keys, options);
    return (
      <ul ref={ref} style={{ position: 'relative' }}>
        {keys.map(key => <li key={key} data-flip-key={key} id={`item-${key}`}>{key}</li>)}
      </ul>
    );
  }

  const render = async (keys: string[]) => {
    await act(async () => { root.render(<List keys={keys} />); });
  };
  const list = () => container.querySelector('ul') as HTMLUListElement;
  const callsFor = (key: string) => animate.mock.calls.filter(([, , owner]) => owner === key);

  beforeEach(() => {
    layout = {};
    options = {};
    reduced = false;
    finishers.length = 0;
    animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return layout[(this as HTMLElement).getAttribute('data-flip-key') ?? ''] ?? 0; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', { configurable: true, get() { return 0; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 300; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return 80; } });
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      writable: true,
      value(this: HTMLElement, keyframes: unknown, options: unknown) {
        animate(keyframes, options, this.getAttribute('data-flip-key') ?? (this.hasAttribute(LIST_GHOST_ATTRIBUTE) ? 'ghost' : ''));
        const animation = { onfinish: null as null | (() => void), oncancel: null as null | (() => void), cancel() {} };
        finishers.push(() => animation.onfinish?.());
        return animation;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, writable: true, value: () => [] });
    window.matchMedia = ((query: string) => ({ matches: reduced && query.includes('reduce'), media: query })) as typeof window.matchMedia;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('does not animate the first render, or a render where nothing moved', async () => {
    layout = { a: 0, b: 100, c: 200 };
    await render(['a', 'b', 'c']);
    await render(['a', 'b', 'c']);

    expect(animate).not.toHaveBeenCalled();
  });

  it('slides the items that only shifted, fades out a copy of the one that traveled, and fades the real one in at its new place', async () => {
    layout = { a: 0, b: 100, c: 200 };
    await render(['a', 'b', 'c']);

    layout = { b: 0, c: 100, a: 200 };
    await render(['b', 'c', 'a']);

    expect(callsFor('b')).toEqual([[[{ transform: 'translateY(100px)' }, { transform: 'none' }], expect.objectContaining({ duration: 400 }), 'b']]);
    expect(callsFor('c')).toHaveLength(1);
    const ghostCalls = callsFor('ghost');
    expect(ghostCalls).toHaveLength(1);
    expect(ghostCalls[0][0]).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    const traveler = callsFor('a');
    expect(traveler).toHaveLength(1);
    expect(traveler[0][0]).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(traveler[0][1]).toEqual(expect.objectContaining({ delay: 150, fill: 'backwards' }));
  });

  it('leaves the faded copy where the item was, without ids or a key, and removes it when it has faded', async () => {
    layout = { a: 0, b: 100, c: 200 };
    await render(['a', 'b', 'c']);
    layout = { b: 0, c: 100, a: 200 };
    await render(['b', 'c', 'a']);

    const copy = list().querySelector(`[${LIST_GHOST_ATTRIBUTE}]`) as HTMLElement;
    expect(copy).not.toBeNull();
    expect(copy.style.top).toBe('0px');
    expect(copy.style.position).toBe('absolute');
    expect(copy.getAttribute('aria-hidden')).toBe('true');
    expect(copy.hasAttribute('inert')).toBe(true);
    expect(copy.id).toBe('');
    expect(copy.hasAttribute('data-flip-key')).toBe(false);
    expect(list().querySelectorAll('[data-flip-key]')).toHaveLength(3);

    await act(async () => { finishers.forEach(finish => finish()); });
    expect(list().querySelector(`[${LIST_GHOST_ATTRIBUTE}]`)).toBeNull();
  });

  it('slides the items below when an item above changes height, without fading anything', async () => {
    layout = { a: 0, b: 100 };
    await render(['a', 'b']);
    layout = { a: 0, b: 160 };
    await render(['a', 'b']);

    expect(callsFor('b')).toEqual([[[{ transform: 'translateY(-60px)' }, { transform: 'none' }], expect.objectContaining({ duration: 400 }), 'b']]);
    expect(callsFor('a')).toHaveLength(0);
    expect(callsFor('ghost')).toHaveLength(0);
  });

  it('fades out a copy of an item that left the list, while the others close the gap', async () => {
    layout = { a: 0, b: 100, c: 200 };
    await render(['a', 'b', 'c']);
    layout = { b: 0, c: 100 };
    await render(['b', 'c']);

    expect(callsFor('b')).toHaveLength(1);
    expect(callsFor('c')).toHaveLength(1);
    expect(callsFor('ghost')).toHaveLength(1);
    const copy = list().querySelector(`[${LIST_GHOST_ATTRIBUTE}]`) as HTMLElement;
    expect(copy.textContent).toBe('a');
    expect(copy.style.top).toBe('0px');
    expect(copy.id).toBe('');

    await act(async () => { finishers.forEach(finish => finish()); });
    expect(list().querySelector(`[${LIST_GHOST_ATTRIBUTE}]`)).toBeNull();
  });

  it('takes its new place at once, without sliding, when it was pushed farther than the slide limit', async () => {
    options = { maxSlidePx: 150 };
    layout = { a: 0, b: 100 };
    await render(['a', 'b']);
    layout = { a: 0, b: 2600 };
    await render(['a', 'b']);
    expect(callsFor('b')).toHaveLength(0);

    layout = { a: 0, b: 2700 };
    await render(['a', 'b']);
    expect(callsFor('b')).toHaveLength(1);
  });

  it('makes fading copies for only as many items as the limit allows when many leave at once', async () => {
    options = { maxLeavingCopies: 2 };
    layout = { a: 0, b: 100, c: 200, d: 300, e: 400 };
    await render(['a', 'b', 'c', 'd', 'e']);
    layout = { e: 0 };
    await render(['e']);

    expect(callsFor('ghost')).toHaveLength(2);
  });

  it('treats a list that is put back after being removed as a new list, so nothing slides from where it was before', async () => {
    function RemovableList({ keys, show }: { keys: string[]; show: boolean }) {
      const ref = useRef<HTMLUListElement>(null);
      useListReorderAnimation(ref, keys);
      return show ? (
        <ul ref={ref} style={{ position: 'relative' }}>
          {keys.map(key => <li key={key} data-flip-key={key}>{key}</li>)}
        </ul>
      ) : null;
    }
    layout = { a: 0, b: 100 };
    await act(async () => { root.render(<RemovableList keys={['a', 'b']} show />); });
    await act(async () => { root.render(<RemovableList keys={['a', 'b']} show={false} />); });
    layout = { a: 0, b: 300 };
    await act(async () => { root.render(<RemovableList keys={['a', 'b']} show />); });

    expect(animate).not.toHaveBeenCalled();
  });

  it('fades in an item that is new', async () => {
    layout = { a: 0 };
    await render(['a']);
    layout = { a: 0, b: 100 };
    await render(['a', 'b']);

    expect(callsFor('b')).toHaveLength(1);
    expect(callsFor('b')[0][0]).toEqual([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }]);
    expect(callsFor('a')).toHaveLength(0);
  });

  it('does nothing at all when the reader asks for reduced motion', async () => {
    reduced = true;
    layout = { a: 0, b: 100 };
    await render(['a', 'b']);
    layout = { b: 0, a: 100 };
    await render(['b', 'a']);

    expect(animate).not.toHaveBeenCalled();
    expect(list().querySelector(`[${LIST_GHOST_ATTRIBUTE}]`)).toBeNull();
  });
});
