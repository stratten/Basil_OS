import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import GraphLensTab from '../GraphLensTab';
import * as lensApi from '../graphLensApi';
import * as bridge from '../../../services/bridge';

const wsMocks = vi.hoisted(() => {
  const eventListeners = new Set<(event: { event_type?: string; [key: string]: unknown }) => void>();
  const connectListeners = new Set<() => void>();
  return {
    subscribe: vi.fn((fn: (event: { event_type?: string; [key: string]: unknown }) => void) => {
      eventListeners.add(fn);
      return () => eventListeners.delete(fn);
    }),
    onConnect: vi.fn((fn: () => void) => {
      connectListeners.add(fn);
      return () => connectListeners.delete(fn);
    }),
    emit: (event: { event_type?: string; [key: string]: unknown }) => {
      eventListeners.forEach((fn) => fn(event));
    },
    clear: () => {
      eventListeners.clear();
      connectListeners.clear();
    },
  };
});

vi.mock('../graphLensApi');
vi.mock('../../../services/bridge', () => ({
  openExistingAgentTaskWidget: vi.fn(),
  openDetachedAgentTaskWindow: vi.fn(),
  openMeetingWorkspace: vi.fn(),
  openConversationThreadWindow: vi.fn(),
  openExternalUrl: vi.fn(),
  enqueueAgentTaskOriginNavigation: vi.fn(),
}));
vi.mock('../../../services/websocket', () => ({
  basilBoardWebSocket: {
    subscribe: wsMocks.subscribe,
    onConnect: wsMocks.onConnect,
  },
}));

function sampleResult(overrides: Partial<lensApi.GraphViewResult> = {}): lensApi.GraphViewResult {
  return {
    spec: {
      title: 'All Open Work',
      layout: 'grouped_cards',
      entity_types: ['agent_task', 'checklist_item', 'todo'],
      work_states: ['open', 'in_progress', 'waiting_user', 'waiting_external'],
      group_by_mode: 'work_state',
    },
    nodes: [
      {
        id: 'n1',
        entity_type: 'checklist_item',
        source_record_id: 'ci-1',
        display_name: 'Avigail Soroka permissions follow-up',
        summary: '',
        work_state: 'waiting_user',
        waiting_on_user: true,
        owner_session_id: 'task-root-1',
        priority_num: 3,
        severity_num: null,
        effort_num: null,
        due_at: null,
        degree: 2,
        attributes: {},
        group_keys: ['waiting_user'],
        links: [
          {
            edge_id: 'e1',
            edge_type: 'belongs_to',
            direction: 'outgoing',
            state: 'active',
            entity_id: 'ent-task-1',
            entity_type: 'agent_task',
            display_name: 'Baobab Inbox Triage',
            source_record_id: 'task-root-1',
          },
          {
            edge_id: 'e2',
            edge_type: 'touches',
            direction: 'outgoing',
            state: 'active',
            entity_id: 'ent-ext-1',
            entity_type: 'external_record',
            display_name: 'gmail_thread:1a2654945b0ecfe9',
            canonical_key: 'gmail:gmail_thread:1a2654945b0ecfe9',
          },
        ],
      },
      {
        id: 'n2',
        entity_type: 'agent_task',
        source_record_id: 'task-root-2',
        display_name: 'Unrelated Open Task',
        summary: '',
        work_state: 'in_progress',
        waiting_on_user: false,
        owner_session_id: 'task-root-2',
        priority_num: 1,
        severity_num: null,
        effort_num: null,
        due_at: null,
        degree: 0,
        attributes: {},
        group_keys: ['in_progress'],
        links: [],
      },
    ],
    edges: [],
    groups: [
      {
        group_id: 'waiting_user',
        label: 'waiting_user',
        node_ids: ['n1'],
        open_count: 1,
        done_count: 0,
        waiting_on_user_count: 1,
        total_effort: 0,
      },
      {
        group_id: 'in_progress',
        label: 'in_progress',
        node_ids: ['n2'],
        open_count: 1,
        done_count: 0,
        waiting_on_user_count: 0,
        total_effort: 0,
      },
    ],
    stats: { node_count: 2, total_matching_count: 2, edge_count: 2, waiting_on_user_count: 1, group_count: 2 },
    coverage_warnings: [],
    ...overrides,
  };
}

describe('GraphLensTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wsMocks.clear();
    vi.mocked(lensApi.listSavedGraphViews).mockResolvedValue([
      {
        id: 'saved-1',
        name: 'My Q4 Focus',
        description: '',
        spec: {
          title: 'My Q4 Focus',
          layout: 'grouped_cards',
          entity_types: ['agent_task'],
          group_by_mode: 'work_state',
        },
      },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('defaults to domain-agnostic open work, shows clickable linked targets, filters by non-URL anchors, and toggles table layout', async () => {
    vi.mocked(lensApi.queryGraphView).mockResolvedValue(sampleResult());

    render(<GraphLensTab />);
    await waitFor(() => expect(screen.getByText('Avigail Soroka permissions follow-up')).toBeTruthy());
    expect(screen.getByText('Waiting on you')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All Open Work' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'My Q4 Focus' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Work by Client' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sync Active Work' })).toBeNull();

    // Clicking a linked agent task opens its detached individual task window so Work Map stays in place.
    fireEvent.click(screen.getByRole('button', { name: /Baobab Inbox Triage/ }));
    expect(bridge.openDetachedAgentTaskWindow).toHaveBeenCalledWith('task-root-1');

    // Clicking a non-URL external anchor filters the Work Map to items linked to that anchor.
    fireEvent.click(screen.getByRole('button', { name: /gmail_thread:1a2654945b0ecfe9/ }));
    expect(screen.getByText(/Linked to: gmail_thread:1a2654945b0ecfe9/)).toBeTruthy();
    expect(screen.queryByText('Unrelated Open Task')).toBeNull();

    // Clearing the filter restores all items.
    fireEvent.click(screen.getByRole('button', { name: 'Clear link filter' }));
    expect(screen.getByText('Unrelated Open Task')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    await waitFor(() => expect(screen.getByRole('table')).toBeTruthy());
    expect(screen.getByRole('button', { name: /Baobab Inbox Triage/ })).toBeTruthy();
  });

  it('refreshes counts silently in real time when WebSocket graph or work events arrive', async () => {
    vi.mocked(lensApi.queryGraphView)
      .mockResolvedValueOnce(sampleResult({ stats: { node_count: 2, total_matching_count: 2, edge_count: 2, waiting_on_user_count: 1, group_count: 2 } }))
      .mockResolvedValueOnce(sampleResult({ stats: { node_count: 3, total_matching_count: 3, edge_count: 5, waiting_on_user_count: 1, group_count: 2 } }));

    render(<GraphLensTab />);
    await waitFor(() => expect(screen.getByText('Items: 2')).toBeTruthy());
    expect(screen.getByText('Links: 2')).toBeTruthy();

    act(() => {
      wsMocks.emit({ event_type: 'entity_graph_updated', entity_id: 'n3' });
    });

    await waitFor(() => expect(screen.getByText('Items: 3')).toBeTruthy(), { timeout: 2000 });
    expect(screen.getByText('Links: 5')).toBeTruthy();
  });

  it('supports search input, entity type filters, pagination, and Inspect Spec JSON toggle', async () => {
    const queryMock = vi.mocked(lensApi.queryGraphView).mockResolvedValue(
      sampleResult({
        stats: {
          node_count: 2,
          total_matching_count: 200,
          offset: 0,
          has_more: true,
          edge_count: 2,
          waiting_on_user_count: 1,
          group_count: 2,
        },
      }),
    );

    render(<GraphLensTab />);
    await waitFor(() => expect(screen.getByText('Items: 2 of 200')).toBeTruthy());

    // Toggle Inspect Spec JSON
    const specBtn = screen.getByRole('button', { name: 'Inspect Spec JSON' });
    fireEvent.click(specBtn);
    expect(screen.getByRole('button', { name: 'Hide Spec JSON' })).toBeTruthy();
    expect(document.querySelector('.graph-lens-spec-preview')?.textContent).toContain('"All Open Work"');

    // Entity type filter chip passes narrowed entity_types to backend query
    fireEvent.click(screen.getByRole('button', { name: 'To-dos' }));
    await waitFor(() => {
      const lastCall = queryMock.mock.calls[queryMock.mock.calls.length - 1][0];
      expect(lastCall.entity_types).toEqual(['todo']);
    });

    // Search input passes search_query to backend query
    const searchInput = screen.getByLabelText('Search Work Map');
    fireEvent.change(searchInput, { target: { value: 'Avigail' } });
    await waitFor(() => {
      const lastCall = queryMock.mock.calls[queryMock.mock.calls.length - 1][0];
      expect(lastCall.search_query).toBe('Avigail');
    }, { timeout: 1000 });

    // Initial batch starts at 36 for instant above-the-fold render and hydrates to 150 when has_more is true.
    await waitFor(() => {
      const limits = queryMock.mock.calls.map(([spec]) => spec.limit);
      expect(limits).toContain(36);
      expect(limits).toContain(150);
    });

    // Show more increases limit to 300
    fireEvent.click(screen.getByRole('button', { name: /Show more/ }));
    await waitFor(() => {
      const lastCall = queryMock.mock.calls[queryMock.mock.calls.length - 1][0];
      expect(lastCall.limit).toBe(300);
    });
  });

  it('steers view through real agent pipeline, renders dynamic relational columns, and handles three-tier freshness banners with dismissal persistence', async () => {
    localStorage.clear();
    const submitSpy = vi.spyOn(lensApi, 'submitGraphLensAgentPrompt').mockResolvedValue({
      success: true,
      agent_task_id: 'task-steer-1',
    });
    const refreshSpy = vi.spyOn(lensApi, 'refreshSavedGraphView').mockResolvedValue({
      view_id: 'saved-ext-1',
      agent_task_id: 'task-refresh-1',
      success: true,
      message: 'Refreshing Salesforce data...',
    });

    vi.mocked(lensApi.listSavedGraphViews).mockResolvedValue([
      {
        id: 'saved-ext-1',
        name: 'Cloud First Tracker',
        description: 'Accounts and projects',
        pinned: true,
        refresh_kind: 'external_sync',
        spec: {
          title: 'Cloud First Tracker',
          layout: 'table',
          entity_types: ['account', 'external_record'],
          group_by_mode: 'entity_type',
          columns: ['arr', 'links:contact'],
        },
      },
    ]);

    vi.mocked(lensApi.queryGraphView).mockResolvedValue(
      sampleResult({
        spec: {
          title: 'Cloud First Tracker',
          layout: 'table',
          entity_types: ['account', 'external_record'],
          group_by_mode: 'entity_type',
          columns: ['arr', 'links:contact'],
          saved_view_id: 'saved-ext-1',
        },
        attribute_definitions: [
          {
            id: 'attr-arr',
            entity_type: 'account',
            key: 'arr',
            label: 'ARR',
            value_type: 'number',
            description: 'Annual recurring revenue',
            is_builtin: false,
          },
        ],
        freshness: {
          tier: 'external',
          external_node_count: 1,
          oldest_synced_at: '2026-12-10T00:00:00Z',
          newest_synced_at: '2026-12-10T00:00:00Z',
          last_refreshed_at: '2026-12-10T00:00:00Z',
          stale_after_hours: 24,
          stale_count: 1,
          age_hours: 120,
          is_stale: true,
          newer_local_changes_count: 0,
          needs_sweep_offer: false,
          refresh_recipe_available: true,
        },
        nodes: [
          {
            id: 'acc-cf',
            entity_type: 'account',
            display_name: 'Cloud First',
            summary: 'Key enterprise account',
            work_state: 'open',
            waiting_on_user: false,
            owner_session_id: null,
            priority_num: null,
            severity_num: null,
            effort_num: null,
            due_at: null,
            last_synced_at: '2026-12-10T00:00:00Z',
            open_url: null,
            degree: 1,
            attributes: { arr: 250000 },
            group_keys: ['account'],
            links: [
              {
                edge_id: 'e-miriam',
                edge_type: 'relates_to',
                direction: 'outgoing',
                state: 'active',
                entity_id: 'c-miriam',
                entity_type: 'contact',
                display_name: 'Miriam Alvarez',
              },
            ],
          },
        ],
      }),
    );

    render(<GraphLensTab />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cloud First Tracker' })).toBeTruthy());

    // Switch to the saved view and table mode.
    fireEvent.click(screen.getByRole('button', { name: 'Cloud First Tracker' }));
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));

    // Dynamic custom attribute column ("ARR") and linked entity chip ("Miriam Alvarez") render.
    await waitFor(() => expect(screen.getByText('250000')).toBeTruthy());
    expect(screen.getByText('Miriam Alvarez')).toBeTruthy();

    // External stale banner appears and can trigger refresh or be dismissed with localStorage persistence.
    expect(screen.getByText(/since this external data was last refreshed/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh now' }));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledWith('saved-ext-1'));

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText(/since this external data was last refreshed/i)).toBeNull());

    // Natural-language steering prompt submits through submitGraphLensAgentPrompt and applies WS graph_view_steered.
    const steerInput = screen.getByLabelText('Ask Basil about or reshape this view');
    fireEvent.change(steerInput, { target: { value: 'focus on Miriam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Basil' }));

    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    expect(submitSpy.mock.calls[0][0].prompt).toBe('focus on Miriam');

    act(() => {
      wsMocks.emit({
        event_type: 'graph_view_steered',
        reply: 'Focused on Miriam Alvarez.',
        spec: {
          title: 'Miriam Focus',
          layout: 'table',
          entity_types: ['account'],
          group_by_mode: 'entity_type',
        },
        result: sampleResult({
          spec: {
            title: 'Miriam Focus',
            layout: 'table',
            entity_types: ['account'],
            group_by_mode: 'entity_type',
          },
        }),
      });
    });

    await waitFor(() => expect(screen.getByText('Focused on Miriam Alvarez.')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save as view' })).toBeTruthy();
  });
});
