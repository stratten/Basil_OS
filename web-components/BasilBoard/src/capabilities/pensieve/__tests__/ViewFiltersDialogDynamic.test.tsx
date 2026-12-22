import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ViewFiltersDialog from '../ViewFiltersDialog';
import { EMPTY_STARTUP_PREFS, type StartupPrefs } from '../startupPrefs';
import { EMPTY_USER_CONTROLS, EMPTY_USER_SCOPE, type UserViewControls } from '../viewFilters';
import type { SortableField } from '../pensieveApi';

const BASE_FIELDS: SortableField[] = [
  { key: 'activity', label: 'Recent activity', value_type: 'date', count: 3 },
  { key: 'created', label: 'Created', value_type: 'date', count: 3 },
  { key: 'name', label: 'Name', value_type: 'text', count: 3 },
];
const PRIORITY: SortableField = { key: 'priority', label: 'Priority', value_type: 'number', count: 2 };

function choose(triggerName: string, optionName: string) {
  fireEvent.click(screen.getByRole('button', { name: triggerName }));
  fireEvent.click(within(screen.getByRole('listbox', { name: triggerName })).getByRole('option', { name: optionName }));
}

function renderDialog(props: {
  controls?: UserViewControls;
  fields?: readonly SortableField[];
  startup?: { value: StartupPrefs; onChange: (next: StartupPrefs) => void };
} = {}) {
  const onApply = vi.fn();
  render(
    <ViewFiltersDialog
      controls={props.controls ?? EMPTY_USER_CONTROLS}
      fields={props.fields}
      onApply={onApply}
      onClose={vi.fn()}
      startup={props.startup ? {
        value: props.startup.value,
        viewChoices: [{ value: 'open_work', label: 'All Open Work' }, { value: 'saved:abc', label: 'My saved view' }],
        onChange: props.startup.onChange,
      } : undefined}
    />,
  );
  return { onApply };
}

describe('ViewFiltersDialog relevance', () => {
  beforeEach(() => window.localStorage.clear());

  it('offers every threshold while the fields are unknown', () => {
    renderDialog();
    expect(screen.getByRole('button', { name: 'Minimum priority' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Minimum severity' })).toBeTruthy();
  });

  it('offers a threshold only when something in view has that field', () => {
    renderDialog({ fields: [...BASE_FIELDS, PRIORITY] });
    expect(screen.getByRole('button', { name: 'Minimum priority' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Minimum severity' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Active within' })).toBeTruthy();
  });

  it('keeps a threshold that is already set so it can be cleared, even when the field is gone', () => {
    renderDialog({ fields: BASE_FIELDS, controls: { scope: { ...EMPTY_USER_SCOPE, minSeverity: 4 }, highlights: [] } });
    expect(screen.getByRole('button', { name: 'Minimum severity' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Minimum priority' })).toBeNull();
  });

  it('offers a highlight condition only when its field is in view, and keeps the one a rule already uses', () => {
    renderDialog({ fields: BASE_FIELDS, controls: { scope: EMPTY_USER_SCOPE, highlights: [{ id: 'h1', condition: 'severity_gte', threshold: 3, ring: 'soft', color: null, fade: false }] } });
    fireEvent.click(screen.getByRole('tab', { name: 'Highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Highlight 1 condition' }));
    const names = within(screen.getByRole('listbox', { name: 'Highlight 1 condition' })).getAllByRole('option').map((option) => option.textContent);
    expect(names).toEqual(['Severity at or above', 'Waiting on you', 'Has an open decision']);
  });

  it('starts a new highlight on a condition that applies to what is in view', () => {
    renderDialog({ fields: BASE_FIELDS });
    fireEvent.click(screen.getByRole('tab', { name: 'Highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add highlight' }));
    expect(screen.getByRole('button', { name: 'Highlight 1 condition' }).textContent).toContain('Waiting on you');
  });
});

describe('ViewFiltersDialog keep finished and start-up', () => {
  beforeEach(() => window.localStorage.clear());

  it('hands back the keep-finished switch with the other filters', () => {
    const { onApply } = renderDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep finished items that belong to open tasks' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply.mock.calls[0][0].scope.keepFinishedOnOpenTasks).toBe(true);
  });

  it('has no Start-up tab unless the tab gives it preferences', () => {
    renderDialog();
    expect(screen.queryByRole('tab', { name: 'Start-up' })).toBeNull();
  });

  it('hands back changed start-up preferences on Apply, and nothing when they did not change', () => {
    const onChange = vi.fn();
    renderDialog({ startup: { value: EMPTY_STARTUP_PREFS, onChange } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('saves the view, layout, and hide-finished choices made on the Start-up tab', () => {
    const onChange = vi.fn();
    renderDialog({ startup: { value: EMPTY_STARTUP_PREFS, onChange } });
    fireEvent.click(screen.getByRole('tab', { name: 'Start-up' }));
    choose('Opens on', 'My saved view');
    choose('Start-up layout', 'Constellation');
    choose('Start-up finished items', 'Hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onChange).toHaveBeenCalledWith({ viewId: 'saved:abc', layout: 'constellation', hideFinished: true });
  });

  it('shows a start-up view that no longer exists as the default view and does not clear it until changed', () => {
    const onChange = vi.fn();
    renderDialog({ startup: { value: { viewId: 'saved:gone', layout: null, hideFinished: null }, onChange } });
    fireEvent.click(screen.getByRole('tab', { name: 'Start-up' }));
    expect(screen.getByRole('button', { name: 'Opens on' }).textContent).toContain('The default view');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not touch the start-up preferences when Reset is pressed', () => {
    const onChange = vi.fn();
    renderDialog({
      controls: { scope: { ...EMPTY_USER_SCOPE, waitingOnUserOnly: true }, highlights: [] },
      startup: { value: { viewId: 'open_work', layout: 'table', hideFinished: true }, onChange },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
