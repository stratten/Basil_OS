import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PensieveSortControl from '../toolbar/PensieveSortControl';
import PensieveTypesMenu from '../toolbar/PensieveTypesMenu';
import type { SortableField } from '../pensieveApi';

vi.mock('@shared/graph/entityGraphApi', () => ({
  listEntityTypeDefinitions: vi.fn(),
}));
import { listEntityTypeDefinitions } from '@shared/graph/entityGraphApi';

const FIELDS: SortableField[] = [
  { key: 'activity', label: 'Recent activity', value_type: 'date', count: 5 },
  { key: 'name', label: 'Name', value_type: 'text', count: 5 },
  { key: 'priority', label: 'Priority', value_type: 'number', count: 2 },
];

function choose(triggerName: string, optionName: string) {
  fireEvent.click(screen.getByRole('button', { name: triggerName }));
  fireEvent.click(within(screen.getByRole('listbox', { name: triggerName })).getByRole('option', { name: optionName }));
}

describe('PensieveSortControl', () => {
  it('renders nothing until the result lists at least one field', () => {
    const { container, rerender } = render(<PensieveSortControl fields={undefined} sortBy={null} sortDir="desc" onChange={vi.fn()} />);
    expect(container.firstChild).toBeNull();
    rerender(<PensieveSortControl fields={[]} sortBy={null} sortDir="desc" onChange={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('offers exactly the fields it is given, plus the view order', () => {
    render(<PensieveSortControl fields={FIELDS} sortBy={null} sortDir="desc" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sort by' }));
    const names = within(screen.getByRole('listbox', { name: 'Sort by' })).getAllByRole('option').map((option) => option.textContent);
    expect(names).toEqual(['View order', 'Recent activity', 'Name', 'Priority']);
    expect(screen.queryByRole('button', { name: 'Highest first' })).toBeNull();
  });

  it('starts a chosen field in its natural direction', () => {
    const onChange = vi.fn();
    render(<PensieveSortControl fields={FIELDS} sortBy={null} sortDir="desc" onChange={onChange} />);
    choose('Sort by', 'Name');
    expect(onChange).toHaveBeenLastCalledWith('name', 'asc');
    choose('Sort by', 'Priority');
    expect(onChange).toHaveBeenLastCalledWith('priority', 'desc');
  });

  it('words the direction by kind of field and switches it', () => {
    const onChange = vi.fn();
    render(<PensieveSortControl fields={FIELDS} sortBy="priority" sortDir="desc" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Highest first' }));
    expect(onChange).toHaveBeenCalledWith('priority', 'asc');
  });

  it('clears the sort when View order is chosen, and shows View order for a key that no longer applies', () => {
    const onChange = vi.fn();
    const { rerender } = render(<PensieveSortControl fields={FIELDS} sortBy="priority" sortDir="desc" onChange={onChange} />);
    choose('Sort by', 'View order');
    expect(onChange).toHaveBeenLastCalledWith(null, 'desc');
    rerender(<PensieveSortControl fields={FIELDS} sortBy="severity" sortDir="desc" onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Sort by' }).textContent).toContain('View order');
    expect(screen.queryByRole('button', { name: /first|A to Z|Z to A/ })).toBeNull();
  });
});

describe('PensieveTypesMenu', () => {
  beforeEach(() => {
    vi.mocked(listEntityTypeDefinitions).mockReset();
  });

  const DEFINITIONS = [
    { type_key: 'agent_task', label: 'Agent task', plural_label: 'Agent tasks', description: '', icon_hint: 'tag', is_hub: false, default_layout: 'table', is_builtin: true, entity_count: 12 },
    { type_key: 'client', label: 'Client', plural_label: 'Clients', description: '', icon_hint: 'tag', is_hub: true, default_layout: 'table', is_builtin: false, entity_count: 3 },
  ];

  it('does not load anything until it is opened, then lists every active type', async () => {
    vi.mocked(listEntityTypeDefinitions).mockResolvedValue(DEFINITIONS);
    render(<PensieveTypesMenu selected={null} viewTypes={['agent_task']} onChange={vi.fn()} />);
    expect(listEntityTypeDefinitions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Types' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Clients/ })).toBeTruthy());
    expect(listEntityTypeDefinitions).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /^Agent tasks/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Clients/ }).getAttribute('aria-pressed')).toBe('false');
  });

  it('adds a type to the view\'s list and hands back null when the choice matches the view again', async () => {
    vi.mocked(listEntityTypeDefinitions).mockResolvedValue(DEFINITIONS);
    const onChange = vi.fn();
    const { rerender } = render(<PensieveTypesMenu selected={null} viewTypes={['agent_task']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Types' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Clients/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^Clients/ }));
    expect(onChange).toHaveBeenLastCalledWith(['agent_task', 'client']);
    rerender(<PensieveTypesMenu selected={['agent_task', 'client']} viewTypes={['agent_task']} onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Types (2)' }).getAttribute('class')).toContain('pensieve-btn--active');
    fireEvent.click(screen.getByRole('button', { name: /^Clients/ }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('never lets the last type be cleared, and can go back to the view\'s types', async () => {
    vi.mocked(listEntityTypeDefinitions).mockResolvedValue(DEFINITIONS);
    const onChange = vi.fn();
    render(<PensieveTypesMenu selected={['client']} viewTypes={['agent_task']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Types (1)' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Clients/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^Clients/ }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: "Use the view's types" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('still lists the view\'s own types and says so when the definitions cannot be loaded', async () => {
    vi.mocked(listEntityTypeDefinitions).mockRejectedValue(new Error('offline'));
    render(<PensieveTypesMenu selected={null} viewTypes={['agent_task', 'todo']} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Types' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not load'));
    expect(screen.getByRole('button', { name: 'Agent tasks' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'To-dos' }).getAttribute('aria-pressed')).toBe('true');
  });
});
