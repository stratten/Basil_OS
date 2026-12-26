import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ToggleChip from '../ToggleChip';

describe('ToggleChip', () => {
  it('reads as selectable when off: the shared outlined chip, not pressed', () => {
    render(<ToggleChip pressed={false}>Links</ToggleChip>);
    const button = screen.getByRole('button', { name: 'Links' });
    expect(button.className).toBe('pensieve-btn pensieve-btn--subtle');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('type')).toBe('button');
  });

  it('reads as selected when on, through both the active class and aria-pressed', () => {
    render(<ToggleChip pressed>Links</ToggleChip>);
    const button = screen.getByRole('button', { name: 'Links' });
    expect(button.className).toContain('pensieve-btn--active');
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps extra classes, forwards attributes and clicks, and honors disabled', () => {
    const onClick = vi.fn();
    const { rerender } = render(<ToggleChip pressed={false} className="extra" title="Show links" onClick={onClick}>Links</ToggleChip>);
    const button = screen.getByRole('button', { name: 'Links' });
    expect(button.className).toContain('extra');
    expect(button.getAttribute('title')).toBe('Show links');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<ToggleChip pressed={false} disabled onClick={onClick}>Links</ToggleChip>);
    fireEvent.click(screen.getByRole('button', { name: 'Links' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
