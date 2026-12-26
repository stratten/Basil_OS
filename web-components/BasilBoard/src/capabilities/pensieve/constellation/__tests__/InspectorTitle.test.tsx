import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityDetails } from '../../entityDetailsApi';
import { RecordConflictError, saveRecordField } from '../../recordEditAdapters';
import InspectorTitle from '../InspectorTitle';

vi.mock('../../recordEditAdapters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../recordEditAdapters')>()),
  saveRecordField: vi.fn(),
}));

const RECORD = {
  graph_native: false,
  source_table: 'todo_items',
  source_record_id: 'todo-rec',
  revision: 4,
  archived: false,
  root_task_id: null,
  removed_from_graph: false,
  aliases_editable: false,
};

function details(overrides: Partial<EntityDetails> = {}): EntityDetails {
  return {
    entity_id: 'e1',
    entity_type: 'todo',
    display_name: 'Send the agenda',
    fields: [],
    attributes: [],
    owner_task: null,
    record: RECORD,
    editable_fields: [
      { key: 'title', label: 'Title', kind: 'text', value: 'Send the agenda', max_length: 200, options: null },
      { key: 'priority', label: 'Priority', kind: 'select', value: 'medium', max_length: null, options: [] },
    ],
    ...overrides,
  };
}

function renderTitle(overrides: Partial<React.ComponentProps<typeof InspectorTitle>> = {}) {
  const props = {
    entityId: 'e1',
    entityType: 'todo',
    displayName: 'Send the agenda',
    details: details(),
    onRenamed: vi.fn(),
    onConflict: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<InspectorTitle {...props} />) };
}

afterEach(() => vi.clearAllMocks());

describe('InspectorTitle', () => {
  it('is a plain heading until the details arrive, and when the name cannot be edited', () => {
    const { container, rerender, props } = renderTitle({ details: null });
    expect(container.querySelector('h3.constellation-inspector__name')?.textContent).toBe('Send the agenda');
    expect(container.querySelector('[title]')).toBeNull();
    rerender(<InspectorTitle {...props} details={details({ editable_fields: [{ key: 'priority', label: 'Priority', kind: 'select', value: 'low', max_length: null, options: [] }] })} />);
    expect(container.querySelector('[title]')).toBeNull();
  });

  it('is a plain heading when the details belong to another item', () => {
    const { container } = renderTitle({ details: details({ entity_id: 'someone-else' }) });
    expect(container.querySelector('[title]')).toBeNull();
  });

  it('renames on double-click and saves to the record with the other editable values', async () => {
    vi.mocked(saveRecordField).mockResolvedValue();
    const { props, container } = renderTitle();
    fireEvent.doubleClick(container.querySelector('h3')!);
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'Send the revised agenda' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(props.onRenamed).toHaveBeenCalledTimes(1));
    expect(saveRecordField).toHaveBeenCalledWith(
      { entityId: 'e1', entityType: 'todo', displayName: 'Send the agenda', record: RECORD },
      'title',
      'Send the revised agenda',
      { title: 'Send the agenda', priority: 'medium' },
    );
    expect(container.querySelector('h3')?.textContent).toBe('Send the revised agenda');
  });

  it('saves a graph-only item under display_name', async () => {
    vi.mocked(saveRecordField).mockResolvedValue();
    const graphOnly = details({
      entity_type: 'client',
      record: { ...RECORD, graph_native: true, source_table: null, source_record_id: null },
      editable_fields: [
        { key: 'display_name', label: 'Name', kind: 'text', value: 'Acme', max_length: 120, options: null },
        { key: 'summary', label: 'Summary', kind: 'multiline', value: '', max_length: 500, options: null },
      ],
    });
    const { props, container } = renderTitle({ entityType: 'client', displayName: 'Acme', details: graphOnly });
    fireEvent.doubleClick(container.querySelector('h3')!);
    const input = screen.getByLabelText('Name') as HTMLInputElement;
    expect(input.maxLength).toBe(120);
    fireEvent.change(input, { target: { value: 'Acme Corp' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(props.onRenamed).toHaveBeenCalledTimes(1));
    expect(vi.mocked(saveRecordField).mock.calls[0][1]).toBe('display_name');
  });

  it('asks the host to reload on a revision conflict and keeps the editor open with the reason', async () => {
    vi.mocked(saveRecordField).mockRejectedValue(new RecordConflictError());
    const { props, container } = renderTitle();
    fireEvent.doubleClick(container.querySelector('h3')!);
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'Mine' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toContain('changed while you were editing');
    expect(props.onConflict).toHaveBeenCalledTimes(1);
    expect(props.onRenamed).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Mine');
  });

  it('shows another failure without asking for a reload', async () => {
    vi.mocked(saveRecordField).mockRejectedValue(new Error('That title is too long.'));
    const { props, container } = renderTitle();
    fireEvent.doubleClick(container.querySelector('h3')!);
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toBe('That title is too long.');
    expect(props.onConflict).not.toHaveBeenCalled();
  });

  it('takes the node\'s own name again once the graph reloads with it', async () => {
    vi.mocked(saveRecordField).mockResolvedValue();
    const { props, container, rerender } = renderTitle();
    fireEvent.doubleClick(container.querySelector('h3')!);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New name' } });
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
    await waitFor(() => expect(container.querySelector('h3')?.textContent).toBe('New name'));
    rerender(<InspectorTitle {...props} displayName="Renamed by the graph" />);
    expect(container.querySelector('h3')?.textContent).toBe('Renamed by the graph');
  });
});
