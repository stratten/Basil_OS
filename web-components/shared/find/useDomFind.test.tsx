// @vitest-environment jsdom

import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDomFind, type DomFind } from './useDomFind';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const latest: { current: DomFind | null } = { current: null };

function Harness({ query, active }: { query: string; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  latest.current = useDomFind({ containerRef: ref, query, active });
  return <div ref={ref} data-testid="region"><p>alpha beta alpha</p></div>;
}

function mount(query: string, active = true) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = (nextQuery: string, nextActive = true) => act(() => { root.render(<Harness query={nextQuery} active={nextActive} />); });
  render(query, active);
  return {
    container,
    render,
    unmount: () => {
      act(() => { root.unmount(); });
      container.remove();
    },
  };
}

describe('useDomFind', () => {
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts the matches and scrolls to the first', () => {
    const view = mount('alpha');
    expect(latest.current?.count).toBe(2);
    expect(latest.current?.index).toBe(0);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('moves to the next match and scrolls again', () => {
    const view = mount('alpha');
    act(() => latest.current?.next());
    expect(latest.current?.index).toBe(1);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    act(() => latest.current?.next());
    expect(latest.current?.index).toBe(0);
    view.unmount();
  });

  it('reports no matches for a missing query and nothing while inactive', () => {
    const view = mount('zzz');
    expect(latest.current?.count).toBe(0);
    expect(scrollIntoView).not.toHaveBeenCalled();
    view.render('alpha', false);
    expect(latest.current?.count).toBe(0);
    view.unmount();
  });

  it('rescans when the content grows, without scrolling again', async () => {
    vi.useFakeTimers();
    const view = mount('alpha');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    await act(async () => {
      const added = document.createElement('p');
      added.textContent = 'alpha again';
      view.container.querySelector('[data-testid="region"]')!.appendChild(added);
      await Promise.resolve();
      vi.advanceTimersByTime(200);
    });
    expect(latest.current?.count).toBe(3);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
