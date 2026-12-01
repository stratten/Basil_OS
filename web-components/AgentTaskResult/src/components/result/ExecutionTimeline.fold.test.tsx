// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressStepsSection } from './ExecutionTimeline';
import type { TimelineEntry } from '../../types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const entry = (id: string, content: string): TimelineEntry => ({
  id,
  type: 'step',
  timestamp: '2026-07-13T12:00:00Z',
  content,
  metadata: { progress_step: content },
});

describe('the inline activity card folds instead of snapping', () => {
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

  const header = () => container.querySelector('.activity-summary-header') as HTMLButtonElement;
  const click = async (element: Element) => { await act(async () => { (element as HTMLElement).click(); }); };

  /** jsdom has no stylesheet, so a region reports no transition and closes at once. This makes every collapsible region report one that does not end until the test ends it. */
  const holdRegionsClosing = () => {
    const original = window.getComputedStyle;
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const style = original(element, pseudo);
      if (!(element instanceof HTMLElement) || !element.classList.contains('basil-collapsible-region')) return style;
      return new Proxy(style, {
        get: (target, property) => (property === 'transitionDuration' ? '0.4s' : property === 'transitionDelay' ? '0s' : Reflect.get(target, property)),
      });
    });
    return () => spy.mockRestore();
  };

  it('draws its rows inside the shared collapsible region, and keeps them mounted but inert while it closes', async () => {
    await act(async () => {
      root.render(<ProgressStepsSection steps={[]} timeline={[entry('a', 'Reading inbox'), entry('b', 'Drafting reply')]} isProcessing={false} />);
    });
    expect(container.querySelector('.activity-summary-list')).toBeNull();

    await click(header());
    const region = container.querySelector('.activity-summary .basil-collapsible-region') as HTMLElement;
    expect(region).not.toBeNull();
    expect(region.querySelector('.activity-summary-list')).not.toBeNull();
    expect(header().getAttribute('aria-expanded')).toBe('true');

    const release = holdRegionsClosing();
    try {
      await click(header());
      expect(header().getAttribute('aria-expanded')).toBe('false');
      const closing = container.querySelector('.activity-summary .basil-collapsible-region') as HTMLElement;
      expect(closing).not.toBeNull();
      expect(closing.hasAttribute('inert')).toBe(true);
      expect(closing.querySelector('.activity-summary-list')).not.toBeNull();

      await act(async () => {
        closing.dispatchEvent(Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'height' }));
      });
      expect(container.querySelector('.activity-summary-list')).toBeNull();
    } finally {
      release();
    }
  });
});
