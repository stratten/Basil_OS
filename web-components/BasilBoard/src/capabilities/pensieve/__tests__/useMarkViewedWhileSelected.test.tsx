import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMarkViewedWhileSelected } from '../useMarkViewedWhileSelected';

vi.mock('../../../services/api', () => ({ getApiBaseUrl: () => 'http://basil.test' }));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const unreadTask = { id: 'node-1', entityType: 'agent_task', sourceRecordId: 'task 1', unread: true };

describe('useMarkViewedWhileSelected', () => {
  it('records the view of a selected unread agent task and then asks the graph to refresh', async () => {
    const onViewed = vi.fn();
    renderHook(() => useMarkViewedWhileSelected(unreadTask, onViewed));
    await waitFor(() => expect(onViewed).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith('http://basil.test/api/v1/agent-tasks/viewed/task%201', { method: 'PUT' });
  });

  it('does nothing for nothing selected, a task already viewed, or an item that is not an agent task', () => {
    const onViewed = vi.fn();
    renderHook(() => useMarkViewedWhileSelected(null, onViewed));
    renderHook(() => useMarkViewedWhileSelected({ ...unreadTask, unread: false }, onViewed));
    renderHook(() => useMarkViewedWhileSelected({ ...unreadTask, entityType: 'todo' }, onViewed));
    renderHook(() => useMarkViewedWhileSelected({ ...unreadTask, sourceRecordId: null }, onViewed));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onViewed).not.toHaveBeenCalled();
  });

  it('does not refresh the graph when the backend refused or could not be reached', async () => {
    const onViewed = vi.fn();
    fetchMock.mockResolvedValueOnce({ ok: false });
    renderHook(() => useMarkViewedWhileSelected(unreadTask, onViewed));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    renderHook(() => useMarkViewedWhileSelected({ ...unreadTask, id: 'node-2' }, onViewed));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(onViewed).not.toHaveBeenCalled();
  });

  it('records again when an update arrives while the task stays selected, but not on a plain re-render', async () => {
    const onViewed = vi.fn();
    const { rerender } = renderHook(({ node }) => useMarkViewedWhileSelected(node, onViewed), { initialProps: { node: unreadTask } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    rerender({ node: { ...unreadTask } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    rerender({ node: { ...unreadTask, unread: false } });
    rerender({ node: { ...unreadTask, unread: true } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
