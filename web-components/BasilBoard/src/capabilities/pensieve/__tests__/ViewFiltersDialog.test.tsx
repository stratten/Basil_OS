import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ViewFiltersDialog from '../ViewFiltersDialog';
import { EMPTY_USER_CONTROLS, EMPTY_USER_SCOPE, type UserViewControls } from '../viewFilters';

function renderDialog(controls: UserViewControls = EMPTY_USER_CONTROLS) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  render(<ViewFiltersDialog controls={controls} onApply={onApply} onClose={onClose} />);
  return { onApply, onClose };
}

function choose(triggerName: string, optionName: string) {
  fireEvent.click(screen.getByRole('button', { name: triggerName }));
  fireEvent.click(within(screen.getByRole('listbox', { name: triggerName })).getByRole('option', { name: optionName }));
}

describe('ViewFiltersDialog', () => {
  beforeEach(() => window.localStorage.clear());

  it('starts empty, with Reset disabled and the Show tab selected', () => {
    renderDialog();
    expect(screen.getByRole('tab', { name: 'Show' }).getAttribute('aria-selected')).toBe('true');
    expect((screen.getByRole('button', { name: 'Reset' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Waiting on you' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('hands back every filter the user set when Apply is pressed, and closes', () => {
    const { onApply, onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Waiting on you' }));
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only items with an open decision' }));
    choose('Minimum priority', '3 or above');
    choose('Minimum severity', '2 or above');
    choose('Active within', 'Last 7 days');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toEqual({
      scope: {
        workStates: ['waiting_user', 'in_progress'],
        waitingOnUserOnly: false,
        decisionPendingOnly: true,
        minPriority: 3,
        minSeverity: 2,
        activeWithinDays: 7,
        keepFinishedOnOpenTasks: false,
        attributeFilters: [],
      },
      highlights: [],
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('turns a chosen threshold back to Any', () => {
    const { onApply } = renderDialog({ scope: { ...EMPTY_USER_SCOPE, minPriority: 4 }, highlights: [] });
    choose('Minimum priority', 'Any');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply.mock.calls[0][0].scope.minPriority).toBeNull();
  });

  it('shows what is already applied and does not change it on Cancel', () => {
    const { onApply, onClose } = renderDialog({ scope: { ...EMPTY_USER_SCOPE, workStates: ['done'] }, highlights: [] });
    expect(screen.getByRole('button', { name: 'Done' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('adds a highlight with a steady ring on priority 3 or above, lets the user edit it, and removes it', () => {
    const { onApply } = renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: 'Highlight' }));
    expect(screen.getByText('No highlights yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add highlight' }));

    expect(screen.getByRole('button', { name: 'Highlight 1 condition' }).textContent).toContain('Priority at or above');
    expect(screen.getByRole('button', { name: 'Highlight 1 ring' }).textContent).toContain('Steady ring');
    choose('Highlight 1 threshold', '5');
    choose('Highlight 1 color', 'Red');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Highlight 1 fade' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const [highlight] = onApply.mock.calls[0][0].highlights;
    expect(highlight).toMatchObject({ condition: 'priority_gte', threshold: 5, ring: 'soft', color: 'danger', fade: true });
  });

  it('hides the threshold for a condition that has none and warns about a highlight that changes nothing', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: 'Highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add highlight' }));
    choose('Highlight 1 condition', 'Waiting on you');
    expect(screen.queryByRole('button', { name: 'Highlight 1 threshold' })).toBeNull();
    choose('Highlight 1 ring', 'No ring');
    expect(screen.getByText(/changes nothing yet/)).toBeTruthy();
  });

  it('removes a highlight', () => {
    const { onApply } = renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: 'Highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply.mock.calls[0][0].highlights).toEqual([]);
  });

  it('keeps edits made on one tab when the user switches to the other', () => {
    const { onApply } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add highlight' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Show' }));
    expect(screen.getByRole('button', { name: 'Open' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply.mock.calls[0][0].scope.workStates).toEqual(['open']);
    expect(onApply.mock.calls[0][0].highlights).toHaveLength(1);
  });

  it('Reset clears the draft but commits nothing until Apply', () => {
    const { onApply } = renderDialog({ scope: { ...EMPTY_USER_SCOPE, minPriority: 4 }, highlights: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply.mock.calls[0][0]).toEqual(EMPTY_USER_CONTROLS);
  });
});
