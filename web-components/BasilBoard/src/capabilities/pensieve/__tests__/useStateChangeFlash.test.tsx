import { useRef } from 'react';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStateChangeFlash } from '../list/useStateChangeFlash';

function FlashList({ items }: { items: Array<[string, string]> }) {
  const listRef = useRef<HTMLUListElement | null>(null);
  useStateChangeFlash(listRef, items);
  return (
    <ul ref={listRef} style={{ ['--primary' as string]: 'rgb(0, 102, 255)' }}>
      {items.map(([key]) => (
        <li key={key} data-flip-key={key}>{key}</li>
      ))}
    </ul>
  );
}

describe('useStateChangeFlash', () => {
  const animate = vi.fn();
  let originalAnimate: typeof HTMLElement.prototype.animate | undefined;

  beforeEach(() => {
    originalAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
    animate.mockClear();
  });

  afterEach(() => {
    if (originalAnimate) {
      HTMLElement.prototype.animate = originalAnimate;
    } else {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });

  it('does not flash on the first render', () => {
    render(<FlashList items={[['a', 'open'], ['b', 'open']]} />);
    expect(animate).not.toHaveBeenCalled();
  });

  it('flashes only the item whose state changed', () => {
    const { rerender, container } = render(<FlashList items={[['a', 'open'], ['b', 'open']]} />);
    rerender(<FlashList items={[['a', 'done'], ['b', 'open']]} />);
    expect(animate).toHaveBeenCalledTimes(1);
    const flashed = animate.mock.contexts[0] as HTMLElement;
    expect(flashed).toBe(container.querySelector('[data-flip-key="a"]'));
    const keyframes = animate.mock.calls[0][0] as Array<{ backgroundColor: string }>;
    expect(keyframes[0].backgroundColor).toContain('rgb(0, 102, 255)');
    expect(keyframes[0].backgroundColor).not.toContain('var(');
  });

  it('does not flash newly added items or unchanged rerenders', () => {
    const { rerender } = render(<FlashList items={[['a', 'open']]} />);
    rerender(<FlashList items={[['a', 'open'], ['c', 'waiting']]} />);
    rerender(<FlashList items={[['a', 'open'], ['c', 'waiting']]} />);
    expect(animate).not.toHaveBeenCalled();
  });

  it('handles keys with quotes and brackets', () => {
    const { rerender } = render(<FlashList items={[['x"]y', 'open']]} />);
    rerender(<FlashList items={[['x"]y', 'done']]} />);
    expect(animate).toHaveBeenCalledTimes(1);
  });
});
