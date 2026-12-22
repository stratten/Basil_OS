import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConstellationNodeRemoval from '../ConstellationNodeRemoval';
import type { ConstellationNode } from '../constellationScene';
import * as removal from '../nodeRemoval';

vi.mock('../nodeRemoval', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../nodeRemoval')>()),
  archiveTaskNode: vi.fn(),
  deleteTaskNode: vi.fn(),
  deleteGraphOnlyNode: vi.fn(),
}));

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
    expect(onRemoved).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }), 'Archived "Old one-liner".');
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
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }), 'Deleted "Old one-liner".'));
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

  it('deletes a graph-only item from the graph and calls it an item', async () => {
    vi.mocked(removal.deleteGraphOnlyNode).mockResolvedValue();
    const onRemoved = vi.fn();
    render(<ConstellationNodeRemoval node={node({ entityType: 'topic', sourceRecordId: null, displayName: 'Stale topic' })} onRemoved={onRemoved} />);
    expect(screen.queryByRole('button', { name: 'Archive task' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete item' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('Delete this item and its links?');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith(expect.anything(), 'Deleted "Stale topic".'));
    expect(removal.deleteGraphOnlyNode).toHaveBeenCalledTimes(1);
    expect(removal.deleteTaskNode).not.toHaveBeenCalled();
  });

  it('draws nothing for an item that mirrors a record kept elsewhere', () => {
    const { container } = render(<ConstellationNodeRemoval node={node({ entityType: 'todo', sourceRecordId: 'todo-1' })} onRemoved={vi.fn()} />);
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
