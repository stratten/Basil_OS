// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginHostResize,
  beginHostResizeForRequestedWidth,
  endHostResize,
  HOST_RESIZE_PINNED_ATTRIBUTE,
  HOST_RESIZE_REGION_ATTRIBUTE,
} from './hostResizeFreeze';
import { useHostResizeFreeze } from './useHostResizeFreeze';
import { watchHostWindowSettle } from './watchHostWindowSettle';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const originalGetAnimations = (document as { getAnimations?: unknown }).getAnimations;
const originalCSSTransition = (globalThis as { CSSTransition?: unknown }).CSSTransition;

class FakeTransition {
  constructor(
    public transitionProperty: string,
    public target: Element | null = null,
    public playState: string = 'running',
  ) {}

  get effect() {
    return { target: this.target };
  }
}

let runningTransitions: FakeTransition[] = [];

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

function frames(count: number) {
  for (let i = 0; i < count; i += 1) {
    act(() => {
      vi.advanceTimersByTime(16);
    });
  }
}

function addRegion(width: number): HTMLElement {
  const region = document.createElement('div');
  region.setAttribute(HOST_RESIZE_REGION_ATTRIBUTE, '');
  region.getBoundingClientRect = () => ({ width }) as DOMRect;
  document.body.appendChild(region);
  return region;
}

describe('host resize freeze', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    setViewport(600, 560);
    runningTransitions = [];
    (globalThis as { CSSTransition?: unknown }).CSSTransition = FakeTransition;
    (document as { getAnimations?: unknown }).getAnimations = () => runningTransitions;
  });

  afterEach(() => {
    endHostResize();
    document.body.innerHTML = '';
    vi.useRealTimers();
    (document as { getAnimations?: unknown }).getAnimations = originalGetAnimations;
    (globalThis as { CSSTransition?: unknown }).CSSTransition = originalCSSTransition;
  });

  describe('watchHostWindowSettle', () => {
    it('settles after the grace period when nothing ever moves', () => {
      const onSettled = vi.fn();
      watchHostWindowSettle(onSettled, { noMotionGraceMs: 200 });
      frames(10);
      expect(onSettled).not.toHaveBeenCalled();
      frames(5);
      expect(onSettled).toHaveBeenCalledTimes(1);
    });

    it('keeps waiting while a layout transition runs and settles a few frames after it ends', () => {
      const onSettled = vi.fn();
      runningTransitions = [new FakeTransition('width')];
      watchHostWindowSettle(onSettled, { noMotionGraceMs: 200, awaitLayoutTransitions: true });
      frames(40);
      expect(onSettled).not.toHaveBeenCalled();

      runningTransitions = [];
      frames(2);
      expect(onSettled).not.toHaveBeenCalled();
      frames(3);
      expect(onSettled).toHaveBeenCalledTimes(1);
    });

    it('ignores a transition on another property and one inside the ignored region', () => {
      const onSettled = vi.fn();
      const region = addRegion(300);
      const inside = document.createElement('div');
      region.appendChild(inside);
      runningTransitions = [new FakeTransition('opacity'), new FakeTransition('width', inside)];
      watchHostWindowSettle(onSettled, {
        noMotionGraceMs: 200,
        awaitLayoutTransitions: true,
        ignoreTransitionsWithin: `[${HOST_RESIZE_REGION_ATTRIBUTE}]`,
      });
      frames(15);
      expect(onSettled).toHaveBeenCalledTimes(1);
    });

    it('stops without calling back when canceled', () => {
      const onSettled = vi.fn();
      const cancel = watchHostWindowSettle(onSettled, { noMotionGraceMs: 200 });
      cancel();
      frames(30);
      expect(onSettled).not.toHaveBeenCalled();
    });
  });

  describe('beginHostResize', () => {
    it('does nothing when the page has no region', () => {
      expect(() => beginHostResize()).not.toThrow();
      frames(5);
    });

    it('holds a region at its current width until the window has moved and settled', () => {
      const region = addRegion(412.5);
      beginHostResize();
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);
      expect(region.style.getPropertyValue('--host-resize-pinned-width')).toBe('412.5px');

      frames(1);
      setViewport(900, 560);
      frames(1);
      setViewport(1000, 560);
      frames(2);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);

      frames(4);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);
      expect(region.style.getPropertyValue('--host-resize-pinned-width')).toBe('');
    });

    it('holds a region through a layout transition that does not move the window', () => {
      const region = addRegion(300);
      runningTransitions = [new FakeTransition('flex-basis')];
      beginHostResize();
      frames(40);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);

      runningTransitions = [];
      frames(5);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);
    });

    it('releases after the grace period when the host ignored the request', () => {
      const region = addRegion(300);
      beginHostResize();
      frames(10);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);
      frames(5);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);
    });

    it('releases at the failsafe even when a transition never ends', () => {
      const region = addRegion(300);
      runningTransitions = [new FakeTransition('width')];
      beginHostResize();
      frames(80);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);
      frames(20);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);
    });

    it('keeps the first measured width on a repeat call and holds a region mounted since', () => {
      const first = addRegion(400);
      beginHostResize();
      first.getBoundingClientRect = () => ({ width: 999 }) as DOMRect;
      const second = addRegion(250);
      beginHostResize();
      expect(first.style.getPropertyValue('--host-resize-pinned-width')).toBe('400px');
      expect(second.style.getPropertyValue('--host-resize-pinned-width')).toBe('250px');
    });

    it('restarts the wait on a repeat call', () => {
      const region = addRegion(300);
      beginHostResize();
      frames(10);
      beginHostResize();
      frames(10);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);
      frames(5);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);
    });
  });

  describe('beginHostResizeForRequestedWidth', () => {
    it('does not hold anything when only the height changes', () => {
      const region = addRegion(300);
      beginHostResizeForRequestedWidth(600);
      beginHostResizeForRequestedWidth(600.4);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);
    });

    it('holds when the requested width differs from the window', () => {
      const region = addRegion(300);
      beginHostResizeForRequestedWidth(988);
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);
    });
  });

  describe('useHostResizeFreeze', () => {
    function Harness({ signature }: { signature: string }) {
      useHostResizeFreeze(signature);
      return null;
    }

    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
    });

    afterEach(() => {
      act(() => root.unmount());
    });

    it('holds nothing on the first render or while the signature stays the same, and holds when it changes', () => {
      const region = addRegion(300);
      act(() => root.render(<Harness signature="false|false" />));
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);

      act(() => root.render(<Harness signature="false|false" />));
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(false);

      act(() => root.render(<Harness signature="true|false" />));
      expect(region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)).toBe(true);
    });
  });
});
