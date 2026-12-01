// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { useFindCursor, useFindQuery } from './useFind';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function renderHook<Props, Result>(hook: (props: Props) => Result, initial: Props) {
  const box = { current: undefined as unknown as Result };
  function Harness({ props }: { props: Props }) {
    box.current = hook(props);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => { root.render(<Harness props={initial} />); });
  return {
    box,
    rerender: (props: Props) => act(() => { root.render(<Harness props={props} />); }),
    unmount: () => act(() => { root.unmount(); }),
  };
}

describe('useFindQuery', () => {
  it('opens, counts repeated opens so the bar can re-focus, and clears the query on close', () => {
    const hook = renderHook(() => useFindQuery(), undefined);
    expect(hook.box.current.isOpen).toBe(false);
    act(() => hook.box.current.open());
    act(() => hook.box.current.setQuery('lisbon'));
    const firstNonce = hook.box.current.focusNonce;
    act(() => hook.box.current.open());
    expect(hook.box.current.focusNonce).toBe(firstNonce + 1);
    expect(hook.box.current.query).toBe('lisbon');
    act(() => hook.box.current.close());
    expect(hook.box.current.isOpen).toBe(false);
    expect(hook.box.current.query).toBe('');
    hook.unmount();
  });
});

describe('useFindCursor', () => {
  const useCursor = ({ count, query }: { count: number; query: string }) => useFindCursor(count, query);

  it('steps forward and back, wrapping at both ends', () => {
    const hook = renderHook(useCursor, { count: 3, query: 'a' });
    expect(hook.box.current.index).toBe(0);
    act(() => hook.box.current.previous());
    expect(hook.box.current.index).toBe(2);
    act(() => hook.box.current.next());
    expect(hook.box.current.index).toBe(0);
    act(() => hook.box.current.next());
    expect(hook.box.current.index).toBe(1);
    hook.unmount();
  });

  it('starts again at the first match when the query changes', () => {
    const hook = renderHook(useCursor, { count: 3, query: 'a' });
    act(() => hook.box.current.next());
    expect(hook.box.current.index).toBe(1);
    hook.rerender({ count: 3, query: 'ab' });
    expect(hook.box.current.index).toBe(0);
    hook.unmount();
  });

  it('keeps the position inside the matches when they shrink, and ignores stepping with none', () => {
    const hook = renderHook(useCursor, { count: 5, query: 'a' });
    act(() => hook.box.current.previous());
    expect(hook.box.current.index).toBe(4);
    hook.rerender({ count: 2, query: 'a' });
    expect(hook.box.current.index).toBe(1);
    hook.rerender({ count: 0, query: 'a' });
    expect(hook.box.current.index).toBe(0);
    act(() => hook.box.current.next());
    act(() => hook.box.current.previous());
    expect(hook.box.current.index).toBe(0);
    hook.unmount();
  });
});
