import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initialAssistantSessionState, resolveTheme } from '../state/assistantSessionReducer';
import { Header } from './Header';

const bridge = vi.hoisted(() => ({
  setWindowPinned: vi.fn(),
}));

vi.mock('../bridge/assistantSessionBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../bridge/assistantSessionBridge')>()),
  setWindowPinned: (pinned: boolean) => bridge.setWindowPinned(pinned),
}));

const theme = resolveTheme(initialAssistantSessionState);

function renderHeader(phase: 'recording' | 'result', isResultChromeCollapsed = false) {
  return render(
    <Header
      state={{ ...initialAssistantSessionState, isResultChromeCollapsed }}
      theme={theme}
      phase={phase}
      showProgressElements={false}
    />,
  );
}

describe('assistant session Header window pin', () => {
  beforeEach(() => {
    bridge.setWindowPinned.mockReset();
  });

  it('starts unpinned and pins and unpins the window from the header', () => {
    renderHeader('recording');

    const pin = screen.getByRole('button', { name: 'Pin to this desktop' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    expect(pin).toHaveClass('assistant-session-header__traffic');
    expect(bridge.setWindowPinned).not.toHaveBeenCalled();

    act(() => pin.click());
    expect(bridge.setWindowPinned).toHaveBeenLastCalledWith(true);

    act(() => screen.getByRole('button', { name: 'Unpin from this desktop' }).click());
    expect(bridge.setWindowPinned.mock.calls).toEqual([[true], [false]]);
    expect(screen.getByRole('button', { name: 'Pin to this desktop' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('draws the pin beside the result collapse control, and not while the result is collapsed', () => {
    const { unmount } = renderHeader('result');
    expect(screen.getByRole('button', { name: 'Collapse results' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pin to this desktop' })).toBeInTheDocument();
    unmount();

    renderHeader('result', true);
    expect(screen.getByRole('button', { name: 'Expand results' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /this desktop/ })).toBeNull();
  });
});
