import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchRemovalImpactForRecord } from '@shared/graph/entityGraphApi';
import ConstellationNodeRemoval from '../ConstellationNodeRemoval';
import type { ConstellationNode } from '../constellationScene';
import * as removal from '../nodeRemoval';

vi.mock('@shared/graph/entityGraphApi', () => ({
  deleteGraphEntity: vi.fn(),
  fetchRemovalImpactForRecord: vi.fn(),
  removeEntityFromPensieve: vi.fn(),
  restoreEntityToPensieve: vi.fn(),
}));
vi.mock('../nodeRemoval', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../nodeRemoval')>()),
  archiveRecordNode: vi.fn(),
  archiveTaskNode: vi.fn(),
  deleteRecordNode: vi.fn(),
  deleteTaskNode: vi.fn(),
  removeGraphOnlyNode: vi.fn(),
  restoreGraphOnlyNode: vi.fn(),
}));

const impact = (warnings: string[]) => ({
  entity_id: 'n1',
  entity_type: 'checklist_item',
  display_name: 'Send the agenda',
  operation: 'delete_record' as const,
  links: 2,
  warnings: warnings.map((text, index) => ({ code: `w${index}`, text })),
});

const node = (overrides: Partial<ConstellationNode> = {}) =>
  ({ id: 'n1', entityType: 'agent_task', displayName: 'Old one-liner', sourceRecordId: 'root-1', workState: 'done', ...overrides }) as ConstellationNode;

describe('ConstellationNodeRemoval', () => {
  afterEach(() => vi.clearAllMocks());

  it('archives a finished task in one click', async () => {
    vi.mocked(removal.archiveTaskNode).mockResolvedValue();
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node()} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive task' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(removal.archiveTaskNode).toHaveBeenCalledWith(expect.objectContaining({ sourceRecordId: 'root-1' }));
    expect(onRemoved).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }), 'Archived "Old one-liner".', undefined);
  });

  it('asks before deleting, lets the person back out, and deletes the task on confirmation', async () => {
    vi.mocked(removal.deleteTaskNode).mockResolvedValue();
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node()} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete task' }).textContent).toContain('Delete this task and its follow-ups?');
    expect(removal.deleteTaskNode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }), 'Deleted "Old one-liner".', undefined));
    expect(removal.deleteTaskNode).toHaveBeenCalledTimes(1);
  });

  it('will not archive a running task, and warns that deleting it stops it', () => {
    render(<ConstellationNodeRemoval node={node({ workState: 'in_progress' })} onRemoved={vi.fn()} />);
    const archive = screen.getByRole('button', { name: 'Archive task' }) as HTMLButtonElement;
    expect(archive.disabled).toBe(true);
    expect(archive.title).toBe('Stop the task before archiving it.');
    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('still running and will be stopped');
  });

  it('offers only Delete for a task that is already archived', () => {
    render(<ConstellationNodeRemoval node={node({ workState: 'archived' })} onRemoved={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Archive task' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete task' })).toBeTruthy();
  });

  it('keeps the item on the map and says why when the backend refuses', async () => {
    vi.mocked(removal.archiveTaskNode).mockRejectedValue(new Error('Stop the task before archiving it.'));
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node()} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive task' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Stop the task before archiving it.');
    expect(onRemoved).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Archive task' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('removes a graph-only item from Pensieve in one click, with no question, and hands the host an Undo that restores it', async () => {
    vi.mocked(removal.removeGraphOnlyNode).mockResolvedValue();
    vi.mocked(removal.restoreGraphOnlyNode).mockResolvedValue();
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node({ entityType: 'topic', sourceRecordId: null, displayName: 'Stale topic' })} onRemoved={onRemoved} />);
    expect(screen.queryByRole('button', { name: 'Archive task' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from Pensieve' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onRemoved.mock.calls[0][1]).toBe('Removed "Stale topic" from Pensieve.');
    const undo = onRemoved.mock.calls[0][2] as () => Promise<void>;
    await undo();
    expect(removal.restoreGraphOnlyNode).toHaveBeenCalledTimes(1);
    expect(removal.deleteTaskNode).not.toHaveBeenCalled();
    expect(removal.deleteRecordNode).not.toHaveBeenCalled();
  });

  it('keeps a graph-only item and says why when the removal fails', async () => {
    vi.mocked(removal.removeGraphOnlyNode).mockRejectedValue(new Error('The graph is busy.'));
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node({ entityType: 'topic', sourceRecordId: null })} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove from Pensieve' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The graph is busy.');
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it('asks before deleting a record, repeats the server warnings, and deletes without waiting on anything', async () => {
    vi.mocked(fetchRemovalImpactForRecord).mockResolvedValue(impact(['Basil may add a deleted item again. Archive it instead if you only want it out of the way.', 'It is waiting on a decision from you.']));
    vi.mocked(removal.deleteRecordNode).mockResolvedValue();
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node({ entityType: 'checklist_item', sourceRecordId: 'item-1', displayName: 'Send the agenda', workState: 'waiting_user' })} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete item' }));
    expect(fetchRemovalImpactForRecord).toHaveBeenCalledWith('checklist_item', 'item-1');
    await waitFor(() => expect(screen.getByRole('alertdialog').textContent).toContain('It is waiting on a decision from you.'));
    expect(screen.getByRole('alertdialog').textContent).toContain('Delete this item for good?');
    expect(screen.getByRole('alertdialog').textContent).toContain('Basil may add a deleted item again.');
    expect(removal.deleteRecordNode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(onRemoved.mock.calls[0][1]).toBe('Deleted "Send the agenda".');
    expect(onRemoved.mock.calls[0][2]).toBeUndefined();
    expect(removal.deleteRecordNode).toHaveBeenCalledTimes(1);
  });

  it('asks the bare question and still deletes when the impact lookup fails', async () => {
    vi.mocked(fetchRemovalImpactForRecord).mockRejectedValue(new Error('offline'));
    vi.mocked(removal.deleteRecordNode).mockResolvedValue();
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node({ entityType: 'todo', sourceRecordId: 'todo-1', displayName: 'Call back' })} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete To-Do' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('Delete this To-Do for good?');
    await Promise.resolve();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
  });

  it('drops a late impact reply that belongs to an item that is no longer shown', async () => {
    let resolveImpact: (value: ReturnType<typeof impact>) => void = () => undefined;
    vi.mocked(fetchRemovalImpactForRecord).mockReturnValueOnce(new Promise((resolve) => { resolveImpact = resolve; }));
    const first = node({ id: 'n1', entityType: 'checklist_item', sourceRecordId: 'item-1' });
    const { rerender } = render(<ConstellationNodeRemoval node={first} onRemoved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete item' }));
    rerender(<ConstellationNodeRemoval node={node({ id: 'n2', entityType: 'checklist_item', sourceRecordId: 'item-2' })} onRemoved={vi.fn()} />);
    resolveImpact(impact(['Stale warning for the first item.']));
    await Promise.resolve();
    vi.mocked(fetchRemovalImpactForRecord).mockResolvedValue(impact([]));
    fireEvent.click(screen.getByRole('button', { name: 'Delete item' }));
    expect(screen.getByRole('alertdialog').textContent).not.toContain('Stale warning');
  });

  it('keeps a record and says why when the server refuses the delete', async () => {
    vi.mocked(fetchRemovalImpactForRecord).mockResolvedValue(impact([]));
    vi.mocked(removal.deleteRecordNode).mockRejectedValue(new Error('This conversation has an active agent. Stop it first.'));
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node({ entityType: 'conversation', sourceRecordId: 'conv-1' })} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete conversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This conversation has an active agent. Stop it first.');
    expect(onRemoved).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Delete conversation' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('archives and restores a checklist item without a confirmation or an Undo', async () => {
    vi.mocked(removal.archiveRecordNode).mockResolvedValue();
    const onRemoved = vi.fn();
    const { rerender } = render(<ConstellationNodeRemoval node={node({ entityType: 'checklist_item', sourceRecordId: 'item-1', displayName: 'Send it', workState: 'open' })} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive item' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(removal.archiveRecordNode).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1' }), true);
    expect(onRemoved.mock.calls[0][1]).toBe('Archived "Send it".');
    expect(onRemoved.mock.calls[0][2]).toBeUndefined();

    rerender(<ConstellationNodeRemoval node={node({ id: 'n3', entityType: 'checklist_item', sourceRecordId: 'item-3', displayName: 'Put away', workState: 'archived' })} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore item' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(2));
    expect(removal.archiveRecordNode).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n3' }), false);
    expect(onRemoved.mock.calls[1][1]).toBe('Restored "Put away".');
  });

  it('offers a To-Do, a meeting, and a conversation only Delete, each under its own name', () => {
    for (const [entityType, name] of [['todo', 'Delete To-Do'], ['meeting', 'Delete meeting'], ['conversation', 'Delete conversation']] as const) {
      const { unmount } = render(<ConstellationNodeRemoval node={node({ entityType, sourceRecordId: 'rec-1' })} onRemoved={vi.fn()} />);
      expect(screen.getByRole('button', { name })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Archive item' })).toBeNull();
      unmount();
    }
  });

  it('draws only Delete in the delete-only variant used by the linked-item rows', () => {
    render(<ConstellationNodeRemoval controls="delete" variant="icon" node={node({ entityType: 'checklist_item', sourceRecordId: 'item-1' })} onRemoved={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Delete item' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Archive item' })).toBeNull();
  });

  it('draws nothing for a record whose node has no source record', () => {
    const { container } = render(<ConstellationNodeRemoval node={node({ entityType: 'todo', sourceRecordId: null })} onRemoved={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('drops a half-answered delete question when another item is shown', () => {
    const { rerender } = render(<ConstellationNodeRemoval node={node()} onRemoved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    rerender(<ConstellationNodeRemoval node={node({ id: 'n2', displayName: 'Another' })} onRemoved={vi.fn()} />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
