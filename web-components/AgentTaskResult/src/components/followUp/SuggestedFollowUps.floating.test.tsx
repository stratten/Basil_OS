// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SuggestedFollowUps } from './SuggestedFollowUps';
import { resetFollowUpPrefillRequests } from '../../store/followUpPrefillStore';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type ObserverCallback = (entries: Array<Partial<IntersectionObserverEntry>>) => void;

describe('SuggestedFollowUps floating state', () => {
  let container: HTMLDivElement;
  let root: Root;
  let callbacks: ObserverCallback[];

  beforeEach(() => {
    resetFollowUpPrefillRequests();
    callbacks = [];
    class FakeObserver {
      constructor(callback: ObserverCallback) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function strip(): HTMLElement {
    return container.querySelector('[data-testid="suggested-follow-ups"]') as HTMLElement;
  }

  function report(top: number, rootBottom: number) {
    act(() => callbacks[callbacks.length - 1]([{ boundingClientRect: { top } as DOMRectReadOnly, rootBounds: { bottom: rootBottom } as DOMRectReadOnly }]));
  }

  it('does not mark the suggestions as floating until their resting place is below the scrolling area, and stops marking once it is on screen', () => {
    act(() => root.render(<SuggestedFollowUps taskKey="task-1" suggestions={['One', 'Two']} />));
    expect(strip().className).not.toContain('suggested-follow-ups--floating');

    report(900, 400);
    expect(strip().className).toContain('suggested-follow-ups--floating');

    report(300, 400);
    expect(strip().className).not.toContain('suggested-follow-ups--floating');

    report(-50, 400);
    expect(strip().className).not.toContain('suggested-follow-ups--floating');
  });

  it('adds a zero-height resting marker after the suggestions and nothing when there are none', () => {
    act(() => root.render(<SuggestedFollowUps taskKey="task-1" suggestions={['One']} />));
    expect(strip().nextElementSibling?.className).toBe('suggested-follow-ups-resting-marker');

    act(() => root.render(<SuggestedFollowUps taskKey="task-1" suggestions={[]} />));
    expect(container.innerHTML).toBe('');
    expect(callbacks.length).toBe(1);
  });

  it('treats the suggestions as floating when IntersectionObserver is unavailable', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    act(() => root.render(<SuggestedFollowUps taskKey="task-1" suggestions={['One']} />));
    expect(strip().className).toContain('suggested-follow-ups--floating');
  });
});
