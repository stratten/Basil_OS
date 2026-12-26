import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../../services/api';
import type { EntityDetails } from '../entityDetailsApi';
import NodeRespondControls, { respondActionsFor } from '../NodeRespondControls';
import { saveRecordField, sendRecordRequest } from '../recordEditAdapters';
import { resolveEditTarget } from '../resolveEditTarget';

vi.mock('../../../services/api', () => ({
  acceptTodoCandidate: vi.fn(),
  cancelTodoItem: vi.fn(),
  completeTodoItem: vi.fn(),
  dismissTodoCandidate: vi.fn(),
  reopenTodoItem: vi.fn(),
}));
vi.mock('../recordEditAdapters', () => ({ saveRecordField: vi.fn(), sendRecordRequest: vi.fn() }));
vi.mock('../resolveEditTarget', () => ({ resolveEditTarget: vi.fn() }));

function details(entityType: string, status: string | null): EntityDetails {
  return {
    entity_id: 'e1',
    entity_type: entityType,
    display_name: 'Thing',
    fields: status ? [{ key: 'status', label: 'Status', value: status, kind: 'text' }] : [],
    attributes: [],
    owner_task: null,
  };
}

function target(entityType: string) {
  return {
    entityId: 'e1',
    entityType,
    displayName: 'Thing',
    record: {
      graph_native: false,
      source_table: 'x',
      source_record_id: 'rec-1',
      revision: 7,
      archived: false,
      root_task_id: 'root-1',
      removed_from_graph: false,
      aliases_editable: false,
    },
  } as never;
}

const keys = (entityType: string, status: string | null) => respondActionsFor(entityType, status).map((action) => action.key);

afterEach(() => vi.clearAllMocks());

describe('respondActionsFor', () => {
  it('offers a checklist item the same decisions its card offers, for the status it is in', () => {
    expect(keys('checklist_item', 'waiting_user')).toEqual(['offer_todo', 'dismiss']);
    expect(keys('checklist_item', 'dropped')).toEqual(['ask_again']);
    for (const status of ['pending', 'in_progress', 'done', 'blocked']) expect(keys('checklist_item', status)).toEqual([]);
  });

  it('offers a To-Do the same status actions its pane offers', () => {
    expect(keys('todo', 'candidate')).toEqual(['accept', 'dismiss']);
    expect(keys('todo', 'open')).toEqual(['complete', 'cancel']);
    expect(keys('todo', 'in_progress')).toEqual(['complete', 'cancel']);
    expect(keys('todo', 'ready_for_review')).toEqual(['complete']);
    for (const status of ['completed', 'dismissed', 'canceled']) expect(keys('todo', status)).toEqual(['reopen']);
  });

  it('offers nothing for a type with no status actions, or when the status is unknown', () => {
    expect(keys('meeting', 'open')).toEqual([]);
    expect(keys('topic', 'open')).toEqual([]);
    expect(keys('todo', null)).toEqual([]);
  });
});

describe('NodeRespondControls', () => {
  it('dismisses a waiting checklist item by dropping it, and asks the host to reload', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target('checklist_item'));
    const onChanged = vi.fn();
    render(<NodeRespondControls node={{ id: 'e1', entityType: 'checklist_item' }} details={details('checklist_item', 'waiting_user')} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(saveRecordField).toHaveBeenCalledWith(expect.anything(), 'status', 'dropped', {});
  });

  it('asks again by putting a dropped item back to waiting on the user', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target('checklist_item'));
    const onChanged = vi.fn();
    render(<NodeRespondControls node={{ id: 'e1', entityType: 'checklist_item' }} details={details('checklist_item', 'dropped')} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask me again' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(saveRecordField).toHaveBeenCalledWith(expect.anything(), 'status', 'waiting_user', {});
  });

  it('offers a checklist item as a To-Do through the item\'s own endpoint and says so', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target('checklist_item'));
    vi.mocked(sendRecordRequest).mockResolvedValue({} as never);
    render(<NodeRespondControls node={{ id: 'e1', entityType: 'checklist_item' }} details={details('checklist_item', 'waiting_user')} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Offer as To-Do' }));
    expect((await screen.findByRole('status')).textContent).toContain('Offered as a To-Do');
    expect(sendRecordRequest).toHaveBeenCalledWith('/api/v1/agent-tasks/root-1/checklist/items/rec-1/todo', { method: 'POST', body: {} });
  });

  it('completes a To-Do at the revision it just loaded', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target('todo'));
    vi.mocked(api.completeTodoItem).mockResolvedValue({} as never);
    const onChanged = vi.fn();
    render(<NodeRespondControls node={{ id: 'e1', entityType: 'todo' }} details={details('todo', 'open')} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.completeTodoItem).toHaveBeenCalledWith('rec-1', 7);
  });

  it('accepts, dismisses, reopens, and cancels a To-Do through its own actions', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target('todo'));
    for (const fn of [api.acceptTodoCandidate, api.dismissTodoCandidate, api.reopenTodoItem, api.cancelTodoItem]) vi.mocked(fn).mockResolvedValue({} as never);
    const cases: Array<[string, string, (typeof api)[keyof typeof api]]> = [
      ['candidate', 'Accept', api.acceptTodoCandidate],
      ['candidate', 'Dismiss', api.dismissTodoCandidate],
      ['completed', 'Reopen', api.reopenTodoItem],
      ['open', 'Cancel', api.cancelTodoItem],
    ];
    for (const [status, name, fn] of cases) {
      const onChanged = vi.fn();
      const { unmount } = render(<NodeRespondControls node={{ id: 'e1', entityType: 'todo' }} details={details('todo', status)} onChanged={onChanged} />);
      fireEvent.click(screen.getByRole('button', { name }));
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(fn).toHaveBeenCalledWith('rec-1', 7);
      unmount();
    }
  });

  it('says why an action failed and still asks the host to reload, so a stale item shows its real state', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target('todo'));
    vi.mocked(api.completeTodoItem).mockRejectedValue(new Error('This To-Do changed. Reload it.'));
    const onChanged = vi.fn();
    render(<NodeRespondControls node={{ id: 'e1', entityType: 'todo' }} details={details('todo', 'open')} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This To-Do changed. Reload it.');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('refuses a To-Do whose revision is unknown instead of guessing', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue({ ...(target('todo') as object), record: { source_record_id: 'rec-1', revision: null } } as never);
    render(<NodeRespondControls node={{ id: 'e1', entityType: 'todo' }} details={details('todo', 'open')} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
    expect((await screen.findByRole('alert')).textContent).toContain('no revision');
    expect(api.completeTodoItem).not.toHaveBeenCalled();
  });

  it('draws nothing in the menu when there is nothing to do, and a reply toggle in the inspector that reports its state', () => {
    const { container, rerender } = render(<NodeRespondControls node={{ id: 'e1', entityType: 'checklist_item' }} details={details('checklist_item', 'done')} onChanged={vi.fn()} />);
    expect(container.firstChild).toBeNull();
    const onToggleReply = vi.fn();
    rerender(<NodeRespondControls node={{ id: 'e1', entityType: 'checklist_item' }} details={details('checklist_item', 'done')} replyOpen onToggleReply={onToggleReply} onChanged={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: 'Reply or follow up' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('data-capability')).toBe('respond');
    fireEvent.click(toggle);
    expect(onToggleReply).toHaveBeenCalledTimes(1);
  });
});

describe('NodeRespondControls layouts', () => {
  it('renders the inline layout as a right-aligned group with a divider, so it can share the graph tools row', () => {
    const { container } = render(
      <NodeRespondControls layout="inline" node={{ id: 'e1', entityType: 'todo' }} details={details('todo', 'open')} replyOpen onToggleReply={vi.fn()} onChanged={vi.fn()} />,
    );
    const group = container.querySelector('.constellation-inspector__respond-group');
    expect(group).not.toBeNull();
    expect(group?.querySelector('.constellation-inspector__tools-divider')).not.toBeNull();
    expect(container.querySelector('.constellation-inspector__respond')).toBeNull();
    const reply = screen.getByRole('button', { name: 'Reply or follow up' });
    expect(reply.getAttribute('aria-expanded')).toBe('true');
    expect(reply.getAttribute('title')).toBe('Reply or follow up');
    expect(reply.hasAttribute('data-tooltip-instant')).toBe(true);
    expect(group?.contains(screen.getByRole('button', { name: 'Mark complete' }))).toBe(true);
  });

  it('keeps the section layout for the right-click menu: its own block, no divider', () => {
    const { container } = render(
      <NodeRespondControls node={{ id: 'e1', entityType: 'todo' }} details={details('todo', 'open')} onToggleReply={vi.fn()} onChanged={vi.fn()} />,
    );
    expect(container.querySelector('.constellation-inspector__section.constellation-inspector__respond')).not.toBeNull();
    expect(container.querySelector('.constellation-inspector__tools-divider')).toBeNull();
  });

  it('shows a failure under the row, full width, in the inline layout', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target('todo'));
    vi.mocked(api.completeTodoItem).mockRejectedValue(new Error('This To-Do changed. Reload it.'));
    const { container } = render(
      <NodeRespondControls layout="inline" node={{ id: 'e1', entityType: 'todo' }} details={details('todo', 'open')} onChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
    const alert = await screen.findByRole('alert');
    expect(alert.className).toContain('constellation-inspector__respond-message');
    expect(container.querySelector('.constellation-inspector__respond-group')?.contains(alert)).toBe(false);
  });

  it('renders nothing when there is neither a reply toggle nor a status action', () => {
    const { container } = render(<NodeRespondControls layout="inline" node={{ id: 'e1', entityType: 'meeting' }} details={details('meeting', 'open')} onChanged={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});

