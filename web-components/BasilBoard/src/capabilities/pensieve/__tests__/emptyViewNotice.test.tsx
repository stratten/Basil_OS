import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { emptyViewNotice } from '../emptyViewNotice';
import ViewBodyStatus from '../list/ViewBodyStatus';
import type { GraphViewResult } from '../pensieveApi';

const result = { coverage_warnings: [], spec: {}, nodes: [], edges: [] } as unknown as GraphViewResult;

describe('emptyViewNotice', () => {
  it('says nothing when finished items are already shown, because they are not why the view is empty', () => {
    expect(emptyViewNotice({ hideFinished: false, viewListsOpenStatesOnly: true })).toBeNull();
    expect(emptyViewNotice({ hideFinished: false, viewListsOpenStatesOnly: false })).toBeNull();
  });

  it('explains that a view limited to open states leaves out items with no state, such as topics', () => {
    const notice = emptyViewNotice({ hideFinished: true, viewListsOpenStatesOnly: true });
    expect(notice?.message).toContain('no state at all');
    expect(notice?.actionLabel).toBe('Show finished');
  });

  it('explains plainly that finished items are hidden when the view has no state limit of its own', () => {
    const notice = emptyViewNotice({ hideFinished: true, viewListsOpenStatesOnly: false });
    expect(notice?.message).toContain('Finished items are hidden');
    expect(notice?.actionLabel).toBe('Show finished');
  });
});

describe('ViewBodyStatus empty state', () => {
  const base = { result, showSpec: false, loading: false, error: null, visibleNodeCount: 0, onRetry: vi.fn() };

  it('shows the notice and runs its action', () => {
    const onEmptyNoticeAction = vi.fn();
    render(<ViewBodyStatus {...base} emptyNotice={emptyViewNotice({ hideFinished: true, viewListsOpenStatesOnly: false })} onEmptyNoticeAction={onEmptyNoticeAction} />);
    expect(screen.getByText('No matching items for this view.')).toBeTruthy();
    expect(screen.getByText(/Finished items are hidden/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show finished' }));
    expect(onEmptyNoticeAction).toHaveBeenCalledTimes(1);
  });

  it('shows only the plain line when there is nothing to explain', () => {
    render(<ViewBodyStatus {...base} emptyNotice={null} onEmptyNoticeAction={vi.fn()} />);
    expect(screen.getByText('No matching items for this view.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show finished' })).toBeNull();
  });

  it('shows no empty state at all while items are on screen', () => {
    render(<ViewBodyStatus {...base} visibleNodeCount={3} emptyNotice={emptyViewNotice({ hideFinished: true, viewListsOpenStatesOnly: true })} onEmptyNoticeAction={vi.fn()} />);
    expect(screen.queryByText('No matching items for this view.')).toBeNull();
  });
});
