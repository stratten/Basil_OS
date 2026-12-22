import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import UserFilterChips from '../toolbar/UserFilterChips';
import { EMPTY_USER_CONTROLS, EMPTY_USER_SCOPE, type UserViewControls } from '../viewFilters';

const CONTROLS: UserViewControls = {
  scope: { ...EMPTY_USER_SCOPE, minPriority: 3, decisionPendingOnly: true },
  highlights: [{ id: 'h1', condition: 'overdue', threshold: 3, ring: 'pulse', color: null, fade: false }],
};

describe('UserFilterChips', () => {
  it('renders nothing when no filter or highlight is on', () => {
    const { container } = render(<UserFilterChips controls={EMPTY_USER_CONTROLS} onChange={vi.fn()} onEdit={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows one chip for each filter and highlight under a labeled group', () => {
    render(<UserFilterChips controls={CONTROLS} onChange={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'Your filters and highlights' })).toBeTruthy();
    expect(screen.getByText('Your filters')).toBeTruthy();
    expect(screen.getByText('Only items with an open decision')).toBeTruthy();
    expect(screen.getByText('Priority 3 or above')).toBeTruthy();
    expect(screen.getByText('Highlight: Overdue, pulsing ring')).toBeTruthy();
  });

  it('removing a chip hands back the controls without it', () => {
    const onChange = vi.fn();
    render(<UserFilterChips controls={CONTROLS} onChange={onChange} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Priority 3 or above' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].scope.minPriority).toBeNull();
    expect(onChange.mock.calls[0][0].scope.decisionPendingOnly).toBe(true);
    expect(onChange.mock.calls[0][0].highlights).toHaveLength(1);
  });

  it('removes a highlight chip', () => {
    const onChange = vi.fn();
    render(<UserFilterChips controls={CONTROLS} onChange={onChange} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Highlight: Overdue, pulsing ring' }));
    expect(onChange.mock.calls[0][0].highlights).toEqual([]);
  });

  it('Clear all empties everything and Edit filters asks to open the dialog', () => {
    const onChange = vi.fn();
    const onEdit = vi.fn();
    render(<UserFilterChips controls={CONTROLS} onChange={onChange} onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(onChange).toHaveBeenCalledWith(EMPTY_USER_CONTROLS);
    fireEvent.click(screen.getByRole('button', { name: 'Edit filters' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});
