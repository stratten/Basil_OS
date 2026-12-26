import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditableField } from '../entityDetailsApi';
import RecordFieldsEditor, { isoToLocalInput, localInputToIso, parseListText } from '../RecordFieldsEditor';
import { RecordConflictError, saveAliases, saveRecordField } from '../recordEditAdapters';

vi.mock('../recordEditAdapters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../recordEditAdapters')>()),
  saveAliases: vi.fn(),
  saveRecordField: vi.fn(),
}));

const FIELDS: EditableField[] = [
  { key: 'title', label: 'Title', kind: 'text', value: 'Send the agenda', max_length: 200, options: null },
  { key: 'waiting_on', label: 'Waiting on', kind: 'text', value: 'Raj', max_length: 200, options: null },
  { key: 'detail', label: 'Detail', kind: 'multiline', value: '', max_length: 2000, options: null },
  { key: 'required', label: 'Required', kind: 'boolean', value: false, max_length: null, options: null },
  { key: 'participants', label: 'Participants', kind: 'list', value: ['Ana', 'Raj'], max_length: null, options: null },
];
const CURRENT = { title: 'Send the agenda', waiting_on: 'Raj', detail: '', required: false, participants: ['Ana', 'Raj'] };

function target(aliasesEditable = false) {
  return {
    entityId: 'e1',
    entityType: 'checklist_item',
    displayName: 'Send the agenda',
    record: {
      graph_native: false,
      source_table: 'agent_checklist_items',
      source_record_id: 'item-1',
      revision: 3,
      archived: false,
      root_task_id: 'root-1',
      removed_from_graph: false,
      aliases_editable: aliasesEditable,
    },
  } as never;
}

function renderEditor(overrides: Partial<React.ComponentProps<typeof RecordFieldsEditor>> = {}) {
  const props = { target: target(), fields: FIELDS, aliases: [], onSaved: vi.fn(), onConflict: vi.fn(), ...overrides };
  const view = render(<RecordFieldsEditor {...props} />);
  return { props, ...view };
}

const typeInto = (element: HTMLElement, value: string) => {
  fireEvent.change(element, { target: { value } });
  fireEvent.blur(element);
};

afterEach(() => vi.clearAllMocks());

describe('RecordFieldsEditor', () => {
  it('saves a changed text field on blur, with the current values of the others, and tells the host', async () => {
    vi.mocked(saveRecordField).mockResolvedValue();
    const { props } = renderEditor();
    typeInto(screen.getByLabelText('Waiting on'), 'Kim');
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledTimes(1));
    expect(saveRecordField).toHaveBeenCalledWith(props.target, 'waiting_on', 'Kim', CURRENT);
  });

  it('does not save a field that was not changed', () => {
    renderEditor();
    fireEvent.blur(screen.getByLabelText('Waiting on'));
    expect(saveRecordField).not.toHaveBeenCalled();
  });

  it('lists no Title field, because the name is edited on the inspector heading', () => {
    renderEditor();
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.getByLabelText('Waiting on')).toBeTruthy();
  });

  it('draws nothing when the name is the only editable field and aliases are not editable', () => {
    const { container } = renderEditor({ fields: [FIELDS[0]] });
    expect(container.firstChild).toBeNull();
  });

  it('clears an optional text field when it is emptied', async () => {
    vi.mocked(saveRecordField).mockResolvedValue();
    const { props } = renderEditor();
    typeInto(screen.getByLabelText('Waiting on'), '');
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledTimes(1));
    expect(saveRecordField).toHaveBeenCalledWith(props.target, 'waiting_on', '', CURRENT);
  });

  it('saves a checkbox the moment it is clicked', async () => {
    vi.mocked(saveRecordField).mockResolvedValue();
    const { props } = renderEditor();
    fireEvent.click(screen.getByLabelText('Required'));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledTimes(1));
    expect(saveRecordField).toHaveBeenCalledWith(props.target, 'required', true, CURRENT);
  });

  it('shows a list as comma-separated text and saves the parsed items', async () => {
    vi.mocked(saveRecordField).mockResolvedValue();
    const { props } = renderEditor();
    expect((screen.getByLabelText('Participants') as HTMLInputElement).value).toBe('Ana, Raj');
    typeInto(screen.getByLabelText('Participants'), 'Ana,  Raj , Kim,');
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledTimes(1));
    expect(saveRecordField).toHaveBeenCalledWith(props.target, 'participants', ['Ana', 'Raj', 'Kim'], CURRENT);
  });

  it('keeps what was typed, says so, and asks the host to reload when another edit won the race', async () => {
    vi.mocked(saveRecordField).mockRejectedValue(new RecordConflictError());
    const { props } = renderEditor();
    typeInto(screen.getByLabelText('Waiting on'), 'My version');
    expect((await screen.findByRole('alert')).textContent).toContain('changed while you were editing');
    expect(props.onConflict).toHaveBeenCalledTimes(1);
    expect(props.onSaved).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Waiting on') as HTMLInputElement).value).toBe('My version');
  });

  it('shows any other failure beside its field and does not ask for a reload', async () => {
    vi.mocked(saveRecordField).mockRejectedValue(new Error('That is too long.'));
    const { props } = renderEditor();
    typeInto(screen.getByLabelText('Waiting on'), 'x');
    expect((await screen.findByRole('alert')).textContent).toBe('That is too long.');
    expect(props.onConflict).not.toHaveBeenCalled();
  });

  it('takes a new stored value for a field the owner did not touch, and keeps the one they typed', () => {
    const { rerender, props } = renderEditor();
    fireEvent.change(screen.getByLabelText('Waiting on'), { target: { value: 'Half-typed' } });
    const reloaded = FIELDS.map((field) => (field.key === 'waiting_on' ? { ...field, value: 'Server value' } : field.key === 'detail' ? { ...field, value: 'Fresh detail' } : field));
    rerender(<RecordFieldsEditor {...props} fields={reloaded} />);
    expect((screen.getByLabelText('Waiting on') as HTMLInputElement).value).toBe('Half-typed');
    expect((screen.getByLabelText('Detail') as HTMLTextAreaElement).value).toBe('Fresh detail');
  });

  it('edits aliases when the record allows it, and saves them through the alias adapter', async () => {
    vi.mocked(saveAliases).mockResolvedValue();
    const { props } = renderEditor({ target: target(true), fields: [], aliases: ['Old name'] });
    expect((screen.getByLabelText('Also known as') as HTMLInputElement).value).toBe('Old name');
    typeInto(screen.getByLabelText('Also known as'), 'Old name, Other name');
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledTimes(1));
    expect(saveAliases).toHaveBeenCalledWith(props.target, ['Old name', 'Other name'], ['Old name']);
  });

  it('draws nothing when there is nothing to edit', () => {
    const { container } = renderEditor({ fields: [], aliases: [] });
    expect(container.firstChild).toBeNull();
  });
});

describe('editor value helpers', () => {
  it('splits a typed list on commas and drops blanks', () => {
    expect(parseListText(' a, ,b ,, c')).toEqual(['a', 'b', 'c']);
    expect(parseListText('')).toEqual([]);
  });

  it('round-trips a time through the local input format, to the minute', () => {
    expect(localInputToIso(isoToLocalInput('2026-02-03T04:05:06Z'))).toBe('2026-02-03T04:05:00.000Z');
  });

  it('gives an empty string for an empty or unparseable time', () => {
    expect(isoToLocalInput('')).toBe('');
    expect(isoToLocalInput('bogus')).toBe('');
    expect(localInputToIso('')).toBe('');
    expect(localInputToIso('bogus')).toBe('');
  });
});
