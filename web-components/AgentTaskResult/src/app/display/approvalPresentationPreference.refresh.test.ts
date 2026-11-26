// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getApprovalPresentationSetting = vi.fn();

vi.mock('../../services/api', () => ({
  getApprovalPresentationSetting: (...args: unknown[]) => getApprovalPresentationSetting(...args),
}));

import {
  getApprovalPresentation,
  refreshApprovalPresentationFromBackend,
  resetApprovalPresentationForTests,
  setApprovalPresentationForChat,
} from './approvalPresentationPreference';

describe('refreshApprovalPresentationFromBackend', () => {
  beforeEach(() => getApprovalPresentationSetting.mockReset());
  afterEach(() => resetApprovalPresentationForTests());

  it('takes the default from the saved setting', async () => {
    getApprovalPresentationSetting.mockResolvedValue({ approval_presentation: 'inline' });
    await refreshApprovalPresentationFromBackend();
    expect(getApprovalPresentation('chat-a')).toBe('inline');
  });

  it('picks up a later change in Settings', async () => {
    getApprovalPresentationSetting.mockResolvedValueOnce({ approval_presentation: 'inline' });
    await refreshApprovalPresentationFromBackend();
    getApprovalPresentationSetting.mockResolvedValueOnce({ approval_presentation: 'popup' });
    await refreshApprovalPresentationFromBackend();
    expect(getApprovalPresentation('chat-a')).toBe('popup');
  });

  it('keeps the default already in place when the read fails', async () => {
    getApprovalPresentationSetting.mockResolvedValueOnce({ approval_presentation: 'inline' });
    await refreshApprovalPresentationFromBackend();
    getApprovalPresentationSetting.mockRejectedValueOnce(new Error('backend is starting'));
    await expect(refreshApprovalPresentationFromBackend()).resolves.toBeUndefined();
    expect(getApprovalPresentation('chat-a')).toBe('inline');
  });

  it('treats a missing or unrecognized value from an older backend as a popup', async () => {
    getApprovalPresentationSetting.mockResolvedValueOnce({});
    await refreshApprovalPresentationFromBackend();
    expect(getApprovalPresentation('chat-a')).toBe('popup');
    getApprovalPresentationSetting.mockResolvedValueOnce({ approval_presentation: 'floating' });
    await refreshApprovalPresentationFromBackend();
    expect(getApprovalPresentation('chat-a')).toBe('popup');
  });

  it('never overrides a chat the reader moved by hand', async () => {
    setApprovalPresentationForChat('chat-a', 'popup');
    getApprovalPresentationSetting.mockResolvedValue({ approval_presentation: 'inline' });
    await refreshApprovalPresentationFromBackend();
    expect(getApprovalPresentation('chat-a')).toBe('popup');
    expect(getApprovalPresentation('chat-b')).toBe('inline');
  });
});
