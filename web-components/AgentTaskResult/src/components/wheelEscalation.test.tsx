// @vitest-environment jsdom

import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { escalateWheel, useWheelEscalation } from './wheelEscalation';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** jsdom lays nothing out, so a scroller is given the numbers a browser would report for it. */
function scroller(parent: Element | null, geometry: { scrollHeight: number; clientHeight: number; scrollTop: number }): HTMLDivElement {
  const element = document.createElement('div');
  element.style.overflowY = 'auto';
  let top = geometry.scrollTop;
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => geometry.scrollHeight });
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => geometry.clientHeight });
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
  parent?.appendChild(element);
  return element;
}

function wheel(target: Element, init: WheelEventInit): WheelEvent {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('escalateWheel', () => {
  let page: HTMLDivElement;
  beforeEach(() => {
    page = document.createElement('div');
    document.body.appendChild(page);
    page.addEventListener('wheel', escalateWheel, { passive: false });
  });
  afterEach(() => page.remove());

  it('leaves the scroll to the inner area while it still has room, in either direction', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    const inner = scroller(outer, { scrollHeight: 500, clientHeight: 200, scrollTop: 100 });

    expect(wheel(inner, { deltaY: 40 }).defaultPrevented).toBe(false);
    expect(wheel(inner, { deltaY: -40 }).defaultPrevented).toBe(false);
    expect(outer.scrollTop).toBe(100);
  });

  it('carries a downward scroll on through the outer container once the inner area is at its bottom', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    const inner = scroller(outer, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });

    const event = wheel(inner, { deltaY: 40 });

    expect(event.defaultPrevented).toBe(true);
    expect(outer.scrollTop).toBe(140);
    expect(inner.scrollTop).toBe(300);
  });

  it('carries an upward scroll on through the outer container once the inner area is at its top', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    const inner = scroller(outer, { scrollHeight: 500, clientHeight: 200, scrollTop: 0 });

    const event = wheel(inner, { deltaY: -30 });

    expect(event.defaultPrevented).toBe(true);
    expect(outer.scrollTop).toBe(70);
  });

  it('skips an outer container that cannot move that way and uses the next one that can', () => {
    const far = scroller(page, { scrollHeight: 2000, clientHeight: 400, scrollTop: 0 });
    const near = scroller(far, { scrollHeight: 600, clientHeight: 300, scrollTop: 300 });
    const inner = scroller(near, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });

    expect(wheel(inner, { deltaY: 25 }).defaultPrevented).toBe(true);
    expect(near.scrollTop).toBe(300);
    expect(far.scrollTop).toBe(25);
  });

  it('changes nothing when no container can move that way either, so the page keeps its own end-of-scroll behavior', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 700 });
    const inner = scroller(outer, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });

    expect(wheel(inner, { deltaY: 40 }).defaultPrevented).toBe(false);
    expect(outer.scrollTop).toBe(700);
  });

  it('counts a position within a pixel of the end as the end', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 0 });
    const inner = scroller(outer, { scrollHeight: 500, clientHeight: 200, scrollTop: 299.4 });

    expect(wheel(inner, { deltaY: 10 }).defaultPrevented).toBe(true);
    expect(outer.scrollTop).toBe(10);
  });

  it('converts line and page wheel units to pixels', () => {
    const outer = scroller(page, { scrollHeight: 2000, clientHeight: 300, scrollTop: 0 });
    const inner = scroller(outer, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });

    wheel(inner, { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE });
    expect(outer.scrollTop).toBe(48);
    wheel(inner, { deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE });
    expect(outer.scrollTop).toBe(348);
  });

  it('never touches a horizontal scroll, a pinch-zoom, or a wheel event with no vertical movement', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    const inner = scroller(outer, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });

    expect(wheel(inner, { deltaY: 5, deltaX: 40 }).defaultPrevented).toBe(false);
    expect(wheel(inner, { deltaY: 40, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(wheel(inner, { deltaY: 0 }).defaultPrevented).toBe(false);
    expect(outer.scrollTop).toBe(100);
  });

  it('does nothing for a pointer that is not over any scroll area', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    const plain = document.createElement('p');
    outer.appendChild(plain);

    expect(wheel(plain, { deltaY: 40 }).defaultPrevented).toBe(false);
    expect(outer.scrollTop).toBe(100);
  });

  it('does not treat an area that only overflows visibly, or has nothing to scroll, as a scroller', () => {
    const outer = scroller(page, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    const roomless = scroller(outer, { scrollHeight: 200, clientHeight: 200, scrollTop: 0 });

    expect(wheel(roomless, { deltaY: 40 }).defaultPrevented).toBe(false);
    expect(outer.scrollTop).toBe(100);
  });
});

describe('useWheelEscalation', () => {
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

  function Panel({ enabled }: { enabled: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useWheelEscalation(ref, enabled);
    return <div ref={ref} data-testid="panel" />;
  }

  it('listens on the container, hands a scroll at the end of an inner area to the container, and stops when disabled', async () => {
    await act(async () => { root.render(<Panel enabled />); });
    const panel = container.querySelector<HTMLElement>('[data-testid="panel"]')!;
    panel.style.overflowY = 'auto';
    let top = 0;
    Object.defineProperty(panel, 'scrollHeight', { configurable: true, get: () => 1000 });
    Object.defineProperty(panel, 'clientHeight', { configurable: true, get: () => 300 });
    Object.defineProperty(panel, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
    const inner = scroller(panel, { scrollHeight: 500, clientHeight: 200, scrollTop: 300 });

    expect(wheel(inner, { deltaY: 20 }).defaultPrevented).toBe(true);
    expect(top).toBe(20);

    await act(async () => { root.render(<Panel enabled={false} />); });

    expect(wheel(inner, { deltaY: 20 }).defaultPrevented).toBe(false);
    expect(top).toBe(20);
  });
});
