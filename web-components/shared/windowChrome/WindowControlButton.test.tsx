// @vitest-environment jsdom

import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindowControlButton } from './WindowControlButton';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('WindowControlButton', () => {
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

  function render(element: ReactElement) {
    act(() => {
      root.render(element);
    });
  }

  function button(): HTMLButtonElement {
    return container.querySelector<HTMLButtonElement>('button')!;
  }

  it('renders a labeled button with a decorative svg and a circle for every kind', () => {
    for (const kind of ['close', 'minimize', 'collapse'] as const) {
      render(<WindowControlButton kind={kind} label={`${kind} label`} onClick={vi.fn()} />);
      expect(button().type).toBe('button');
      expect(button().getAttribute('aria-label')).toBe(`${kind} label`);
      expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(container.querySelectorAll('circle.basil-window-control-circle')).toHaveLength(1);
    }
  });

  it('draws the cross for close, the dash for minimize, and the chevron only for collapse', () => {
    render(<WindowControlButton kind="close" label="Close" onClick={vi.fn()} />);
    expect(container.querySelectorAll('line')).toHaveLength(2);
    expect(container.querySelector('path')).toBeNull();
    render(<WindowControlButton kind="minimize" label="Minimize" onClick={vi.fn()} />);
    expect(container.querySelectorAll('line')).toHaveLength(1);
    expect(container.querySelector('path')).toBeNull();
    render(<WindowControlButton kind="collapse" label="Collapse" onClick={vi.fn()} />);
    expect(container.querySelectorAll('line')).toHaveLength(0);
    expect(container.querySelector('path.basil-window-control-chevron')).not.toBeNull();
  });

  it('draws the pin as one head path and one needle line, filled through is-pinned only while pressed', () => {
    render(<WindowControlButton kind="pin" label="Pin window" onClick={vi.fn()} />);
    expect(container.querySelectorAll('circle.basil-window-control-circle')).toHaveLength(1);
    expect(container.querySelectorAll('line')).toHaveLength(1);
    expect(container.querySelector('path')?.getAttribute('class')).toBe('basil-window-control-pin');
    expect(button().hasAttribute('aria-pressed')).toBe(false);
    render(<WindowControlButton kind="pin" label="Pin window" pressed={false} onClick={vi.fn()} />);
    expect(container.querySelector('path')?.getAttribute('class')).toBe('basil-window-control-pin');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    render(<WindowControlButton kind="pin" label="Unpin window" pressed onClick={vi.fn()} />);
    expect(container.querySelector('path')?.getAttribute('class')).toBe('basil-window-control-pin is-pinned');
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(button().getAttribute('aria-label')).toBe('Unpin window');
  });

  it('calls the handler once with no arguments', () => {
    const onClick = vi.fn();
    render(<WindowControlButton kind="close" label="Close" onClick={onClick} />);
    act(() => button().click());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith();
  });

  it('rotates the chevron through the is-collapsed class only while collapsed', () => {
    render(<WindowControlButton kind="collapse" label="Collapse" onClick={vi.fn()} />);
    expect(container.querySelector('path')?.getAttribute('class')).toBe('basil-window-control-chevron');
    render(<WindowControlButton kind="collapse" label="Expand" collapsed onClick={vi.fn()} />);
    expect(container.querySelector('path')?.getAttribute('class')).toBe('basil-window-control-chevron is-collapsed');
  });

  it('sets aria-pressed only when the host asks for it, including an explicit false', () => {
    render(<WindowControlButton kind="collapse" label="Collapse" onClick={vi.fn()} />);
    expect(button().hasAttribute('aria-pressed')).toBe(false);
    render(<WindowControlButton kind="collapse" label="Collapse" pressed={false} onClick={vi.fn()} />);
    expect(button().getAttribute('aria-pressed')).toBe('false');
    render(<WindowControlButton kind="collapse" label="Expand" pressed collapsed onClick={vi.fn()} />);
    expect(button().getAttribute('aria-pressed')).toBe('true');
  });

  it('sets a tooltip naming the shortcut only when the host passes a shortcut hint', () => {
    render(<WindowControlButton kind="collapse" label="Collapse window" onClick={vi.fn()} />);
    expect(button().hasAttribute('title')).toBe(false);
    render(<WindowControlButton kind="collapse" label="Collapse window" shortcutHint="⌘E" onClick={vi.fn()} />);
    expect(button().getAttribute('title')).toBe('Collapse window (⌘E)');
    expect(button().getAttribute('aria-label')).toBe('Collapse window');
  });

  it('disables the button only when the host asks for it, and a disabled button does not call the handler', () => {
    const onClick = vi.fn();
    render(<WindowControlButton kind="close" label="Close" onClick={onClick} />);
    expect(button().disabled).toBe(false);
    render(<WindowControlButton kind="close" label="Close" disabled onClick={onClick} />);
    expect(button().disabled).toBe(true);
    act(() => button().click());
    expect(onClick).not.toHaveBeenCalled();
  });

  it('passes the host button class through unchanged and adds none of its own', () => {
    render(<WindowControlButton kind="close" label="Close" className="host-btn host-btn--close" onClick={vi.fn()} />);
    expect(button().className).toBe('host-btn host-btn--close');
    render(<WindowControlButton kind="close" label="Close" onClick={vi.fn()} />);
    expect(button().hasAttribute('class')).toBe(false);
  });
});
