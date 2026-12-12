// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePresenceTransition } from './usePresenceTransition';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Harness({ visible }: { visible: boolean }) {
  const transition = usePresenceTransition(visible);
  if (!transition.shouldRender) return null;
  return (
    <div
      data-phase={transition.phase}
      onTransitionEnd={transition.completeTransition}
    />
  );
}

function RefHarness({ visible }: { visible: boolean }) {
  const transition = usePresenceTransition(visible);
  if (!transition.shouldRender) return null;
  return (
    <div
      ref={transition.regionRef}
      data-phase={transition.phase}
      onTransitionEnd={transition.completeTransition}
    />
  );
}

describe('usePresenceTransition', () => {
  const animationFrames: FrameRequestCallback[] = [];

  beforeEach(() => {
    animationFrames.length = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      animationFrames.push(callback);
      return animationFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not render an initially hidden region', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => root.render(<Harness visible={false} />));
    expect(container.firstElementChild).toBeNull();

    act(() => root.unmount());
  });

  it('keeps an initially visible region in its entering phase until the next frame', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => {
      root.render(<Harness visible />);
    });
    expect(container.firstElementChild?.getAttribute('data-phase')).toBe('entering');

    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });
    expect(container.firstElementChild?.getAttribute('data-phase')).toBe('present');

    act(() => root.unmount());
  });

  it('retains an exiting region until its own structural transition completes', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => {
      root.render(<Harness visible />);
    });
    act(() => {
      animationFrames.shift()?.(0);
    });
    act(() => {
      root.render(<Harness visible={false} />);
    });
    const region = container.firstElementChild as HTMLElement;
    expect(region.dataset.phase).toBe('exiting');

    act(() => {
      region.dispatchEvent(new TransitionEvent('transitionend', {
        bubbles: true,
        propertyName: 'opacity',
      }));
    });
    expect(container.firstElementChild).toBeNull();

    act(() => root.unmount());
  });

  it('removes a region hidden before it finished entering, because no exit transition would ever run', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => {
      root.render(<Harness visible />);
    });
    expect(container.firstElementChild?.getAttribute('data-phase')).toBe('entering');

    // Still entering: it is invisible and styled exactly like an exiting region, so the browser would never send a transitionend.
    act(() => {
      root.render(<Harness visible={false} />);
    });

    expect(container.firstElementChild).toBeNull();

    act(() => root.unmount());
  });

  it('can show a region again after it was removed mid-entrance', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => {
      root.render(<Harness visible />);
    });
    act(() => {
      root.render(<Harness visible={false} />);
    });
    act(() => {
      root.render(<Harness visible />);
    });
    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });

    expect((container.firstElementChild as HTMLElement).dataset.phase).toBe('present');

    act(() => root.unmount());
  });

  it('ignores child transition events and supports an interrupted exit', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => {
      root.render(<Harness visible />);
    });
    act(() => {
      animationFrames.shift()?.(0);
    });
    act(() => {
      root.render(<Harness visible={false} />);
    });
    const region = container.firstElementChild as HTMLElement;
    const child = document.createElement('span');
    region.appendChild(child);

    act(() => {
      child.dispatchEvent(new TransitionEvent('transitionend', {
        bubbles: true,
        propertyName: 'opacity',
      }));
    });
    expect(region.dataset.phase).toBe('exiting');

    act(() => {
      root.render(<Harness visible />);
    });
    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });
    expect((container.firstElementChild as HTMLElement).dataset.phase).toBe('present');

    act(() => root.unmount());
  });

  it('skips transition phases when reduced motion is requested', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => {
      root.render(<Harness visible />);
    });
    expect((container.firstElementChild as HTMLElement).dataset.phase).toBe('present');

    act(() => {
      root.render(<Harness visible={false} />);
    });
    expect(container.firstElementChild).toBeNull();

    act(() => root.unmount());
  });

  it('cancels a pending animation frame when unmounted', () => {
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => root.render(<Harness visible />));
    act(() => root.unmount());

    expect(cancelAnimationFrame).toHaveBeenCalled();
  });
  it('removes an exiting region whose element has no running animation, because no transitionend will arrive', () => {
    vi.stubGlobal('getComputedStyle', () => ({ transitionDuration: '0.2s', transitionDelay: '0s' }));
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => root.render(<RefHarness visible />));
    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });
    expect(container.firstElementChild?.getAttribute('data-phase')).toBe('present');

    act(() => root.render(<RefHarness visible={false} />));
    expect(container.firstElementChild?.getAttribute('data-phase')).toBe('exiting');

    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });
    expect(container.firstElementChild).toBeNull();

    act(() => root.unmount());
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
  });

  it('keeps an exiting region mounted while its element is still animating', () => {
    vi.stubGlobal('getComputedStyle', () => ({ transitionDuration: '0.2s', transitionDelay: '0s' }));
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [{}] });
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => root.render(<RefHarness visible />));
    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });
    act(() => root.render(<RefHarness visible={false} />));
    act(() => {
      while (animationFrames.length > 0) animationFrames.shift()?.(0);
    });
    expect(container.firstElementChild?.getAttribute('data-phase')).toBe('exiting');

    act(() => root.unmount());
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
  });

  it('keeps an exiting region mounted when its fade ends while its width is still moving, and removes it when the width ends', () => {
    const widthTransition = { transitionProperty: 'width', playState: 'running' };
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [widthTransition] });
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => root.render(<Harness visible />));
    act(() => {
      animationFrames.shift()?.(0);
    });
    act(() => root.render(<Harness visible={false} />));
    const region = container.firstElementChild as HTMLElement;

    act(() => {
      region.dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: 'opacity' }));
    });
    expect(container.firstElementChild).toBe(region);
    expect(region.dataset.phase).toBe('exiting');

    widthTransition.playState = 'finished';
    act(() => {
      region.dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: 'width' }));
    });
    expect(container.firstElementChild).toBeNull();

    act(() => root.unmount());
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
  });

  it('removes an exiting region when its fade ends and only a non-size transition is running', () => {
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
      configurable: true,
      value: () => [{ transitionProperty: 'transform', playState: 'running' }],
    });
    const container = document.createElement('div');
    const root = createRoot(container);

    act(() => root.render(<Harness visible />));
    act(() => {
      animationFrames.shift()?.(0);
    });
    act(() => root.render(<Harness visible={false} />));
    const region = container.firstElementChild as HTMLElement;

    act(() => {
      region.dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: 'opacity' }));
    });
    expect(container.firstElementChild).toBeNull();

    act(() => root.unmount());
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
  });
});
