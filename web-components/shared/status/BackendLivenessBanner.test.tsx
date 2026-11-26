// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKEND_DISCONNECTED_MESSAGE,
  BACKEND_STALE_MESSAGE,
  BackendLivenessBanner,
  BackendLivenessNotice,
} from './BackendLivenessBanner';
import type { BackendLivenessSource } from './useBackendLiveness';
import type { BackendLivenessState } from '../websocket/reconnectingWebSocket';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class FakeSource implements BackendLivenessSource {
  private handlers: Array<(state: BackendLivenessState) => void> = [];
  state: BackendLivenessState = 'connecting';

  subscribeLiveness(handler: (state: BackendLivenessState) => void): () => void {
    this.handlers.push(handler);
    handler(this.state);
    return () => {
      this.handlers = this.handlers.filter((item) => item !== handler);
    };
  }

  emit(state: BackendLivenessState): void {
    this.state = state;
    for (const handler of this.handlers) handler(state);
  }

  get subscriberCount(): number {
    return this.handlers.length;
  }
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
  container.remove();
});

function alert(): HTMLElement | null {
  return container.querySelector('[role="alert"]');
}

describe('BackendLivenessNotice', () => {
  it('renders nothing while connecting or live', () => {
    act(() => root.render(<BackendLivenessNotice liveness="connecting" />));
    expect(container.innerHTML).toBe('');
    act(() => root.render(<BackendLivenessNotice liveness="live" />));
    expect(container.innerHTML).toBe('');
  });

  it('renders a labeled alert for stale and disconnected states', () => {
    act(() => root.render(<BackendLivenessNotice liveness="stale" />));
    expect(alert()?.textContent).toContain(BACKEND_STALE_MESSAGE);
    expect(alert()?.getAttribute('data-liveness')).toBe('stale');

    act(() => root.render(<BackendLivenessNotice liveness="disconnected" />));
    expect(alert()?.textContent).toContain(BACKEND_DISCONNECTED_MESSAGE);
    expect(alert()?.getAttribute('data-liveness')).toBe('disconnected');
  });
});

describe('BackendLivenessNotice presentation', () => {
  it('keeps the full message in the title and the text so the compact line stays readable to assistive technology', () => {
    act(() => root.render(<BackendLivenessNotice liveness="disconnected" />));
    expect(alert()?.getAttribute('title')).toBe(BACKEND_DISCONNECTED_MESSAGE);
    expect(alert()?.querySelector('.backend-liveness-banner__text')?.textContent).toBe(BACKEND_DISCONNECTED_MESSAGE);
    expect(alert()?.querySelector('.backend-liveness-banner__marker')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('does not promise recovery it cannot guarantee', () => {
    expect(BACKEND_STALE_MESSAGE).not.toMatch(/automatically/i);
  });

  it('shrinks to a thin line in a collapsed or narrow window instead of covering the content', () => {
    const css = readFileSync('../shared/status/backend-liveness-banner.css', 'utf8');
    const compact = css.slice(css.indexOf('@media (max-height: 140px), (max-width: 240px)'));
    expect(compact).toContain('height: 4px;');
    expect(compact).toMatch(/\.backend-liveness-banner__marker\s*\{\s*display: none;/);
    expect(compact).toMatch(/\.backend-liveness-banner__text\s*\{[^}]*clip: rect\(0 0 0 0\)/);
    expect(css).toMatch(/\.backend-liveness-banner\s*\{[^}]*pointer-events: none;/);
  });
});

describe('BackendLivenessBanner', () => {
  it('follows the source and unsubscribes on unmount', () => {
    const source = new FakeSource();
    act(() => root.render(<BackendLivenessBanner socket={source} />));
    expect(alert()).toBeNull();

    act(() => source.emit('stale'));
    expect(alert()?.textContent).toContain(BACKEND_STALE_MESSAGE);

    act(() => source.emit('live'));
    expect(alert()).toBeNull();

    act(() => source.emit('disconnected'));
    expect(alert()?.textContent).toContain(BACKEND_DISCONNECTED_MESSAGE);

    act(() => root.unmount());
    expect(source.subscriberCount).toBe(0);
    root = createRoot(container);
  });
});
