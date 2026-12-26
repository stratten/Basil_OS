import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphViewNode, GraphViewResult, GraphViewSpec } from '../pensieveApi';
import { useGraphViewLoader } from '../useGraphViewLoader';

const queryGraphView = vi.hoisted(() => vi.fn());
vi.mock('../pensieveApi', async (importOriginal) => ({ ...(await importOriginal<typeof import('../pensieveApi')>()), queryGraphView }));
vi.mock('../../../services/websocket', () => ({ basilBoardWebSocket: { subscribe: () => () => undefined } }));

const spec: GraphViewSpec = { title: 'All', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: false, limit: 150 };

function task(overrides: Partial<GraphViewNode> = {}): GraphViewNode {
  return {
    id: 'task-node', entity_type: 'agent_task', display_name: 'A task', source_record_id: 'task-1', summary: '', work_state: 'done',
    waiting_on_user: false, owner_session_id: 'task-1', priority_num: null, severity_num: null, effort_num: null, due_at: null,
    degree: 0, attributes: {}, group_keys: ['done'], links: [], ...overrides,
  };
}

function resultOf(node: GraphViewNode): GraphViewResult {
  return {
    spec,
    nodes: [node],
    edges: [],
    groups: [],
    stats: { node_count: 1, edge_count: 0, waiting_on_user_count: 0, group_count: 1, has_more: false },
    coverage_warnings: [],
  };
}

beforeEach(() => queryGraphView.mockReset());

describe('useGraphViewLoader silent refresh', () => {
  it('adopts a refresh whose only change is that the task was viewed', async () => {
    queryGraphView.mockResolvedValueOnce(resultOf(task({ unread: true })));
    const { result } = renderHook(() => useGraphViewLoader(spec, () => undefined));
    await waitFor(() => expect(result.current.result?.nodes[0].unread).toBe(true));

    queryGraphView.mockResolvedValueOnce(resultOf(task({ unread: false })));
    act(() => result.current.refreshSilently());
    await waitFor(() => expect(result.current.result?.nodes[0].unread).toBe(false));
  });

  it('adopts a refresh whose only change is that the task was paused', async () => {
    queryGraphView.mockResolvedValueOnce(resultOf(task({ work_state: 'in_progress', paused: false })));
    const { result } = renderHook(() => useGraphViewLoader(spec, () => undefined));
    await waitFor(() => expect(result.current.result?.nodes[0].paused).toBe(false));

    queryGraphView.mockResolvedValueOnce(resultOf(task({ work_state: 'in_progress', paused: true })));
    act(() => result.current.refreshSilently());
    await waitFor(() => expect(result.current.result?.nodes[0].paused).toBe(true));
  });

  it('keeps the same result object when nothing it draws changed', async () => {
    queryGraphView.mockResolvedValueOnce(resultOf(task()));
    const { result } = renderHook(() => useGraphViewLoader(spec, () => undefined));
    await waitFor(() => expect(result.current.result).not.toBeNull());
    const first = result.current.result;

    queryGraphView.mockResolvedValueOnce(resultOf(task()));
    act(() => result.current.refreshSilently());
    await waitFor(() => expect(queryGraphView).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(result.current.result).toBe(first);
  });
});
