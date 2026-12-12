// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindowPinButton } from './WindowPinButton';
import { useWindowPin } from './useWindowPin';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function PinnableWindow({ postPinned }: { postPinned: (pinned: boolean) => void }) {
  const { isPinned, togglePin } = useWindowPin(postPinned);
  return <WindowPinButton isPinned={isPinned} onToggle={togglePin} className="host-control" />;
}

describe('WindowPinButton and useWindowPin', () => {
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

  const button = () => container.querySelector('button')!;
  const press = () => act(() => button().dispatchEvent(new MouseEvent('click', { bubbles: true })));

  it('starts unpinned, as an outline whose label offers to pin', () => {
    act(() => root.render(<PinnableWindow postPinned={vi.fn()} />));

    expect(button().getAttribute('aria-label')).toBe('Pin to this desktop');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    expect(button().className).toBe('host-control');
    expect(container.querySelector('path')?.getAttribute('class')).toBe('basil-window-control-pin');
  });

  it('pins on the first press, tells the host the new state, and fills the pin', () => {
    const postPinned = vi.fn();
    act(() => root.render(<PinnableWindow postPinned={postPinned} />));

    press();

    expect(postPinned).toHaveBeenCalledTimes(1);
    expect(postPinned).toHaveBeenCalledWith(true);
    expect(button().getAttribute('aria-label')).toBe('Unpin from this desktop');
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('path')?.getAttribute('class')).toBe('basil-window-control-pin is-pinned');
  });

  it('unpins on the second press and sends each state exactly once, in order', () => {
    const postPinned = vi.fn();
    act(() => root.render(<PinnableWindow postPinned={postPinned} />));

    press();
    press();
    press();

    expect(postPinned.mock.calls).toEqual([[true], [false], [true]]);
    expect(button().getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps its state when the page re-renders', () => {
    const postPinned = vi.fn();
    act(() => root.render(<PinnableWindow postPinned={postPinned} />));
    press();

    act(() => root.render(<PinnableWindow postPinned={postPinned} />));

    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(postPinned).toHaveBeenCalledTimes(1);
  });
});
