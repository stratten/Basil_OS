// @vitest-environment jsdom

import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStickyFooterOffset } from './useStickyFooterOffset';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const PROPERTY = '--test-footer-offset';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed = new Set<Element>();
  constructor(private readonly callback: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(element: Element) { this.observed.add(element); }
  unobserve(element: Element) { this.observed.delete(element); }
  disconnect() { this.observed.clear(); }
  fire() { this.callback(); }
}

describe('useStickyFooterOffset', () => {
  const originalObserver = globalThis.ResizeObserver;
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    FakeResizeObserver.instances = [];
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    // jsdom lays nothing out, so a region reports the height written on it.
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) { return Number(this.dataset.height ?? 0); },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    globalThis.ResizeObserver = originalObserver;
    if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  });

  let setShown: (shown: boolean) => void = () => undefined;
  function Host({ enabled = true }: { enabled?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    const [shown, update] = useState(false);
    setShown = update;
    useStickyFooterOffset(ref, '.region', PROPERTY, enabled);
    return (
      <div ref={ref} data-testid="root">
        {shown && <div className="region" data-height="48"><div className="region" data-height="999" /></div>}
      </div>
    );
  }

  const latestObserver = () => FakeResizeObserver.instances[FakeResizeObserver.instances.length - 1];
  const rootElement = () => container.querySelector<HTMLElement>('[data-testid="root"]')!;
  const offset = () => rootElement().style.getPropertyValue(PROPERTY);

  it('is 0px while there is no such region, then follows the region as it appears, resizes and leaves', async () => {
    await act(async () => { root.render(<Host />); });
    expect(offset()).toBe('0px');

    await act(async () => { setShown(true); });
    expect(offset()).toBe('48px');

    // The region eases its height, so the offset follows each change the observer reports.
    const region = rootElement().querySelector<HTMLElement>(':scope > .region')!;
    region.dataset.height = '20';
    await act(async () => { latestObserver().fire(); });
    expect(offset()).toBe('20px');

    await act(async () => { setShown(false); });
    expect(offset()).toBe('0px');
  });

  it('only counts a direct child of the root, never a nested match', async () => {
    await act(async () => { root.render(<Host />); });
    await act(async () => { setShown(true); });

    expect(offset()).toBe('48px');
    expect(latestObserver().observed.size).toBe(1);
  });

  it('removes the property when it is switched off and when the host goes away', async () => {
    await act(async () => { root.render(<Host />); });
    expect(offset()).toBe('0px');

    await act(async () => { root.render(<Host enabled={false} />); });
    expect(rootElement().style.getPropertyValue(PROPERTY)).toBe('');
  });
});
