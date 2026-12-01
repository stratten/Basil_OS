// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import FollowUpCaptureRefusedNotice, { FOLLOW_UP_REFUSED_NOTICE_MS } from './FollowUpCaptureRefusedNotice';
import { agentStore } from '../store/agentStore';
import '../services/bridge';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

function render(capturing: boolean) {
  act(() => { root.render(<FollowUpCaptureRefusedNotice capturing={capturing} />); });
}

function refuse(message: string) {
  act(() => { window.basilAgentTask?.onFollowUpCaptureRefused(message); });
}

function notice(): HTMLElement | null {
  return container.querySelector('.follow-up-refused-notice');
}

beforeEach(() => {
  vi.useFakeTimers();
  agentStore.consumePendingFollowUpParent();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.useRealTimers();
});

describe('follow-up capture refused notice', () => {
  it('shows nothing until native refuses a recording', () => {
    render(false);
    expect(notice()).toBeNull();
  });

  it('says why when native refuses the recording', () => {
    render(false);
    refuse('Another task window is recording.');
    expect(notice()?.getAttribute('role')).toBe('status');
    expect(notice()?.textContent).toContain('Another task window is recording.');
  });

  it('falls back to a plain sentence when native sends no reason', () => {
    render(false);
    refuse('   ');
    expect(notice()?.textContent).toContain('A follow-up recording could not start.');
  });

  it('goes away when dismissed', () => {
    render(false);
    refuse('Another task window is recording.');
    act(() => { notice()?.querySelector('button')?.click(); });
    expect(notice()).toBeNull();
  });

  it('goes away on its own after the notice time', () => {
    render(false);
    refuse('Another task window is recording.');
    act(() => { vi.advanceTimersByTime(FOLLOW_UP_REFUSED_NOTICE_MS - 1); });
    expect(notice()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(notice()).toBeNull();
  });

  it('starts the notice time again when it is refused a second time', () => {
    render(false);
    refuse('Another task window is recording.');
    act(() => { vi.advanceTimersByTime(FOLLOW_UP_REFUSED_NOTICE_MS - 1000); });
    refuse('Another task window is recording.');
    act(() => { vi.advanceTimersByTime(FOLLOW_UP_REFUSED_NOTICE_MS - 1000); });
    expect(notice()).not.toBeNull();
  });

  it('goes away once this window is recording', () => {
    render(false);
    refuse('Another task window is recording.');
    render(true);
    expect(notice()).toBeNull();
  });

  it('drops the follow-up the window was set up to receive, so the next task is not filed under it', () => {
    render(false);
    agentStore.setPendingFollowUpParent('root-1');
    refuse('Another task window is recording.');
    expect(agentStore.consumePendingFollowUpParent()).toBeNull();
  });

  it('stops listening when the window unmounts', () => {
    render(false);
    act(() => { root.unmount(); });
    root = createRoot(container);
    expect(() => window.basilAgentTask?.onFollowUpCaptureRefused('Another task window is recording.')).not.toThrow();
    expect(notice()).toBeNull();
  });
});
