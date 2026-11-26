// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyHostApprovalPresentation,
  getApprovalPresentation,
  resetApprovalPresentationForTests,
  setApprovalPresentationForChat,
} from './approvalPresentationPreference';

describe('approvalPresentationPreference', () => {
  afterEach(() => resetApprovalPresentationForTests());

  it('shows prompts in a popup until the host says otherwise', () => {
    expect(getApprovalPresentation('chat-a')).toBe('popup');
  });

  it('follows the host setting for every chat, and treats an unknown or missing value as a popup', () => {
    applyHostApprovalPresentation('inline');
    expect(getApprovalPresentation('chat-a')).toBe('inline');
    expect(getApprovalPresentation('chat-b')).toBe('inline');
    applyHostApprovalPresentation('sideways');
    expect(getApprovalPresentation('chat-a')).toBe('popup');
    applyHostApprovalPresentation('inline');
    applyHostApprovalPresentation(undefined);
    expect(getApprovalPresentation('chat-a')).toBe('popup');
  });

  it('keeps a move in one chat to that chat, whatever the setting is', () => {
    applyHostApprovalPresentation('inline');
    setApprovalPresentationForChat('chat-a', 'popup');
    expect(getApprovalPresentation('chat-a')).toBe('popup');
    expect(getApprovalPresentation('chat-b')).toBe('inline');

    applyHostApprovalPresentation('popup');
    setApprovalPresentationForChat('chat-b', 'inline');
    expect(getApprovalPresentation('chat-b')).toBe('inline');
    expect(getApprovalPresentation('chat-c')).toBe('popup');
  });

  it('lets a chat that was moved stay where the reader put it when the setting changes later', () => {
    setApprovalPresentationForChat('chat-a', 'inline');
    applyHostApprovalPresentation('inline');
    applyHostApprovalPresentation('popup');
    expect(getApprovalPresentation('chat-a')).toBe('inline');
  });

  it('notifies only when something visible changed', async () => {
    const { useApprovalPresentation } = await import('./approvalPresentationPreference');
    expect(typeof useApprovalPresentation).toBe('function');
    const listener = vi.fn();
    const { createRoot } = await import('react-dom/client');
    const { act, createElement } = await import('react');
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div');
    const root = createRoot(host);
    function Probe() {
      listener(useApprovalPresentation('chat-a'));
      return null;
    }
    act(() => root.render(createElement(Probe)));
    const initialCalls = listener.mock.calls.length;
    act(() => applyHostApprovalPresentation('popup'));
    expect(listener.mock.calls.length).toBe(initialCalls);
    act(() => applyHostApprovalPresentation('inline'));
    expect(listener).toHaveBeenLastCalledWith('inline');
    act(() => root.unmount());
  });
});
