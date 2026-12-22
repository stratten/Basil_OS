import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PensieveTab from '../PensieveTab';
import * as lensApi from '../pensieveApi';
import { resetPensieveSteeringSession } from '../steering/usePensieveSteeringSession';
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

vi.mock('../pensieveApi');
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

describe('PensieveTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wsMocks.clear();
    resetPensieveSteeringSession();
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

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Avigail Soroka permissions follow-up')).toBeTruthy());
    expect(screen.getByText('Waiting on you')).toBeTruthy();
    const viewPicker = screen.getByRole('button', { name: 'View' });
    expect(viewPicker.textContent).toContain('All Open Work');
    fireEvent.click(viewPicker);
    expect(screen.getByRole('option', { name: 'All Open Work' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'My Q4 Focus' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Work by Client' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Sync Active Work' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'All Open Work' }));

    // Clicking a linked agent task opens its detached individual task window so Pensieve stays in place.
    fireEvent.click(screen.getByRole('button', { name: /Baobab Inbox Triage/ }));
    expect(bridge.openDetachedAgentTaskWindow).toHaveBeenCalledWith('task-root-1');

    // Clicking a non-URL external anchor filters the Pensieve to items linked to that anchor.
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

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Items: 2')).toBeTruthy());
    expect(screen.getByText('Links: 2')).toBeTruthy();

    act(() => {
      wsMocks.emit({ event_type: 'entity_graph_updated', entity_id: 'n3' });
    });

    await waitFor(() => expect(screen.getByText('Items: 3')).toBeTruthy(), { timeout: 2000 });
    expect(screen.getByText('Links: 5')).toBeTruthy();
  });

  it('shows loaded versus total waiting counts and toggles archived-task items through the query spec', async () => {
    const queryMock = vi.mocked(lensApi.queryGraphView).mockImplementation((spec) =>
      Promise.resolve(
        sampleResult({
          stats: {
            node_count: 2,
            total_matching_count: 2,
            edge_count: 2,
            waiting_on_user_count: 1,
            waiting_on_user_total: spec.include_archived_tasks ? 9 : 5,
            hidden_archived_count: spec.include_archived_tasks ? 0 : 4,
            group_count: 2,
          },
        }),
      ),
    );

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Waiting on you: 1 of 5')).toBeTruthy());
    expect(queryMock.mock.calls[0][0].include_archived_tasks).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Show archived (4)' }));
    await waitFor(() => expect(screen.getByText('Waiting on you: 1 of 9')).toBeTruthy());
    const lastSpec = queryMock.mock.calls[queryMock.mock.calls.length - 1][0];
    expect(lastSpec.include_archived_tasks).toBe(true);
    expect(screen.getByRole('button', { name: 'Showing archived' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('hides finished items in the cards by default and shows them when Show finished is turned on', async () => {
    const queryMock = vi.mocked(lensApi.queryGraphView).mockImplementation(() => Promise.resolve(sampleResult()));
    const lastSpec = () => queryMock.mock.calls[queryMock.mock.calls.length - 1][0];

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Items: 2')).toBeTruthy());
    expect(queryMock.mock.calls[0][0].hide_finished).toBe(true);
    expect(queryMock.mock.calls[0][0].work_states).toEqual(['open', 'in_progress', 'waiting_user', 'waiting_external']);
    expect(screen.queryByRole('button', { name: 'Hide finished' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show finished' }).getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Show finished' }));
    await waitFor(() => expect(lastSpec().hide_finished).toBe(false));
    expect(lastSpec().work_states).toBeNull();
    expect(screen.getByRole('button', { name: 'Show finished' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Show finished' }));
    await waitFor(() => expect(lastSpec().hide_finished).toBe(true));
    expect(lastSpec().work_states).toEqual(['open', 'in_progress', 'waiting_user', 'waiting_external']);
  });

  it('hides finished items in the constellation by default too, and Show finished brings back exactly those', async () => {
    const queryMock = vi.mocked(lensApi.queryGraphView).mockImplementation(() => Promise.resolve(sampleResult()));
    const lastSpec = () => queryMock.mock.calls[queryMock.mock.calls.length - 1][0];

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Items: 2')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Constellation' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Focus Solar System' })).toBeTruthy());
    await waitFor(() => expect(lastSpec().layout).toBe('constellation_3d'));
    expect(lastSpec().hide_finished).toBe(true);
    expect(lastSpec().work_states).toEqual(['open', 'in_progress', 'waiting_user', 'waiting_external']);
    expect(screen.getByRole('button', { name: 'Show finished' }).getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Show finished' }));
    await waitFor(() => expect(lastSpec().hide_finished).toBe(false));
    expect(lastSpec().work_states).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show finished' }));
    await waitFor(() => expect(lastSpec().hide_finished).toBe(true));
    expect(lastSpec().work_states).toEqual(['open', 'in_progress', 'waiting_user', 'waiting_external']);
  });

  it('ties the constellation\'s Show more and Show less to the page it loads, and starts over when the view changes', async () => {
    const hasMoreStats = { node_count: 2, total_matching_count: 900, has_more: true, edge_count: 1, waiting_on_user_count: 1, group_count: 2 };
    const queryMock = vi.mocked(lensApi.queryGraphView).mockImplementation(() => Promise.resolve(sampleResult({ stats: hasMoreStats })));
    const lastSpec = () => queryMock.mock.calls[queryMock.mock.calls.length - 1][0];

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Items: 2 of 900')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Constellation' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Focus Solar System' })).toBeTruthy());
    await waitFor(() => expect(lastSpec().layout).toBe('constellation_3d'));
    // The header no longer carries a second Show more; the one on the map is the only one.
    expect(screen.getAllByRole('button', { name: 'Show more' }).length).toBe(1);
    // Show less is available from the first view on: it narrows what is drawn without loading anything different.
    expect((screen.getByRole('button', { name: 'Show less' }) as HTMLButtonElement).disabled).toBe(false);
    const initialLimit = lastSpec().limit;
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(lastSpec().limit).toBe(initialLimit);
    expect((screen.getByRole('button', { name: 'Show less' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(lastSpec().limit).toBe(300));
    expect((screen.getByRole('button', { name: 'Show less' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    await waitFor(() => expect(lastSpec().limit).toBeLessThan(300));

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(lastSpec().limit).toBe(300));
    fireEvent.click(screen.getByRole('button', { name: 'Show finished' }));
    await waitFor(() => expect(lastSpec().hide_finished).toBe(false));
    expect(lastSpec().limit).toBeLessThan(300);
  });

  it('keeps the constellation where the user left it when a live change leaves it with nothing to show', async () => {
    vi.mocked(lensApi.queryGraphView)
      .mockResolvedValueOnce(sampleResult())
      // Switching to the constellation changes the spec, which loads once more.
      .mockResolvedValueOnce(sampleResult())
      .mockResolvedValue(sampleResult({
        nodes: [],
        groups: [],
        stats: { node_count: 0, total_matching_count: 0, edge_count: 0, waiting_on_user_count: 0, group_count: 0 },
      }));

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Items: 2')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Constellation' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Focus Solar System' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Focus Solar System' }));
    expect(screen.getByRole('button', { name: 'Focus Solar System' }).getAttribute('aria-pressed')).toBe('true');

    act(() => {
      wsMocks.emit({ event_type: 'entity_graph_updated', entity_id: 'n1' });
    });

    await waitFor(() => expect(screen.getByText('No matching items for this view.')).toBeTruthy(), { timeout: 2000 });
    // The map was not rebuilt from scratch: it is still in the solar system, not back at the global clusters.
    expect(screen.getByRole('button', { name: 'Focus Solar System' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('does not keep an empty constellation for a different view', async () => {
    vi.mocked(lensApi.queryGraphView).mockResolvedValue(sampleResult({
      nodes: [],
      groups: [],
      stats: { node_count: 0, total_matching_count: 0, edge_count: 0, waiting_on_user_count: 0, group_count: 0 },
    }));

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('No matching items for this view.')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Constellation' }));
    expect(screen.queryByRole('button', { name: 'Focus Solar System' })).toBeNull();
  });

  it('clears Loading more and keeps the hydrated size when a silent refresh supersedes background hydration', async () => {
    const pagedResult = (nodeCount: number) => sampleResult({
      stats: { node_count: nodeCount, total_matching_count: 200, offset: 0, has_more: true, edge_count: 2, waiting_on_user_count: 1, group_count: 2 },
    });
    let resolveHydration: (value: lensApi.GraphViewResult) => void = () => {};
    const limits: Array<number | undefined> = [];
    vi.mocked(lensApi.queryGraphView).mockImplementation((spec) => {
      limits.push(spec.limit);
      if (limits.length === 1) return Promise.resolve(pagedResult(36));
      if (limits.length === 2) {
        return new Promise<lensApi.GraphViewResult>((resolve) => {
          resolveHydration = resolve;
        });
      }
      return Promise.resolve(pagedResult(150));
    });

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Loading more...')).toBeTruthy());
    expect(limits).toEqual([36, 150]);

    act(() => {
      wsMocks.emit({ event_type: 'entity_graph_updated', entity_id: 'n3' });
    });

    await waitFor(() => expect(screen.getByText('Items: 150 of 200')).toBeTruthy(), { timeout: 2000 });
    expect(limits[2]).toBe(150);
    await waitFor(() => expect(screen.queryByText('Loading more...')).toBeNull());

    await act(async () => {
      resolveHydration(pagedResult(150));
    });
    expect(screen.queryByText('Loading more...')).toBeNull();
    expect(screen.getByText('Items: 150 of 200')).toBeTruthy();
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

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Items: 2 of 200')).toBeTruthy());

    // Toggle Inspect Spec JSON
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: /Inspect Spec JSON/ }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('button', { name: /Hide Spec JSON/ })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('.pensieve-spec-preview')?.textContent).toContain('"All Open Work"');

    // Entity type filter chip passes narrowed entity_types to backend query
    fireEvent.click(screen.getByRole('button', { name: 'To-dos' }));
    await waitFor(() => {
      const lastCall = queryMock.mock.calls[queryMock.mock.calls.length - 1][0];
      expect(lastCall.entity_types).toEqual(['todo']);
    });

    // Search input passes search_query to backend query
    const searchInput = screen.getByLabelText('Search Pensieve');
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
    const submitSpy = vi.spyOn(lensApi, 'submitPensieveAgentPrompt').mockResolvedValue({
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

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'View' })).toBeTruthy());

    // Switch to the saved view and table mode.
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Cloud First Tracker' })).toBeTruthy());
    fireEvent.click(screen.getByRole('option', { name: 'Cloud First Tracker' }));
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

    // Natural-language steering prompt submits with a pre-correlated agentTaskId, displays the active prompt + live WS progress before the HTTP call resolves, and applies WS graph_view_steered.
    const submitHold: {
      resolve?: (v: { success: boolean; agent_task_id?: string | null; message?: string }) => void;
    } = {};
    submitSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          submitHold.resolve = resolve;
        }),
    );
    const steerInput = screen.getByLabelText('Ask Basil about or reshape this view');
    fireEvent.change(steerInput, { target: { value: 'focus on Miriam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Basil' }));

    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    expect(submitSpy.mock.calls[0][0].prompt).toBe('focus on Miriam');
    const preboundTaskId = submitSpy.mock.calls[0][0].agentTaskId;
    expect(typeof preboundTaskId).toBe('string');
    expect(preboundTaskId).toBeTruthy();

    // Submitted prompt remains visible in the working strip while waiting for the backend.
    expect(screen.getByText(/focus on Miriam/)).toBeTruthy();

    // Intermediate WS agent_progress_update events correlate immediately via the client-generated agentTaskId.
    act(() => {
      wsMocks.emit({
        event_type: 'agent_progress_update',
        agent_task_id: preboundTaskId,
        session_type: 'surface_steering',
        message: 'Querying work ledger for Miriam Alvarez...',
      });
    });
    await waitFor(() =>
      expect(screen.getAllByText('Querying work ledger for Miriam Alvarez...').length).toBeGreaterThan(0),
    );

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
    submitHold.resolve?.({ success: true, agent_task_id: preboundTaskId, message: 'Done' });

    await waitFor(() => expect(screen.getByText('Focused on Miriam Alvarez.')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save as view' })).toBeTruthy();
  });

  it('offers an agent instead of starting one, and starts it only when the user presses Start', async () => {
    vi.mocked(lensApi.queryGraphView).mockResolvedValue(sampleResult());
    const submitSpy = vi.spyOn(lensApi, 'submitPensieveAgentPrompt')
      .mockImplementationOnce(async () => {
        act(() => {
          wsMocks.emit({
            event_type: 'graph_delegation_proposed',
            prompt: 'Email the owners of the overdue items.',
            summary: 'Sending email needs an agent.',
          });
        });
        return { success: true, agent_task_id: null, message: 'I can have an agent send those emails.' };
      })
      .mockResolvedValueOnce({ success: true, agent_task_id: 'confirmed-run', message: 'Started.' });

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Avigail Soroka permissions follow-up')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Ask Basil about or reshape this view'), { target: { value: 'email the owners of overdue items' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Basil' }));

    await waitFor(() => expect(screen.getByText('Email the owners of the overdue items.')).toBeTruthy());
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy.mock.calls[0][0]).toMatchObject({ confirmBeforeDelegating: true });
    expect(submitSpy.mock.calls[0][0].delegationConfirmed).toBeFalsy();

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(2));
    expect(submitSpy.mock.calls[1][0]).toMatchObject({
      prompt: 'Email the owners of the overdue items.',
      delegationConfirmed: true,
    });
    await waitFor(() => expect(screen.getByText('Started')).toBeTruthy());
  });

  it('keeps a running steering transcript and tracks work handed to the full agent', async () => {
    vi.mocked(lensApi.queryGraphView).mockResolvedValue(sampleResult());
    const submitHold: {
      resolve?: (v: { success: boolean; agent_task_id?: string | null; message?: string }) => void;
    } = {};
    const submitSpy = vi.spyOn(lensApi, 'submitPensieveAgentPrompt').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          submitHold.resolve = resolve;
        }),
    );

    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Avigail Soroka permissions follow-up')).toBeTruthy());
    expect(screen.getByText(/Your directions and what came of them stay here/)).toBeTruthy();

    const composer = screen.getByLabelText('Ask Basil about or reshape this view') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'start an agent for overdue work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Basil' }));
    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    const taskId = submitSpy.mock.calls[0][0].agentTaskId as string;
    expect(taskId).toBeTruthy();
    expect(composer.disabled).toBe(true);

    // An untagged event for the submitted task id means the backend promoted the run to a visible agent task.
    act(() => {
      wsMocks.emit({ event_type: 'agent_task_progress', agent_task_id: taskId, message: 'Creating follow-up tasks' });
    });
    await waitFor(() => expect(screen.getByText('Handed to agent')).toBeTruthy());
    expect(screen.getByText('Agent running')).toBeTruthy();
    expect(composer.disabled).toBe(false);

    await act(async () => {
      submitHold.resolve?.({ success: true, agent_task_id: taskId, message: 'Started an agent for 3 overdue items.' });
    });
    await waitFor(() => expect(screen.getByText('Started an agent for 3 overdue items.')).toBeTruthy());

    act(() => {
      wsMocks.emit({ event_type: 'agent_task_result', agent_task_id: taskId, success: true, message: 'Created 3 follow-ups.' });
    });
    await waitFor(() => expect(screen.getByText('Agent finished')).toBeTruthy());
    expect(screen.getByText('Handed to agent')).toBeTruthy();

    // A late event from the finished task does not revive it, but a follow-up run in the same chain does.
    act(() => {
      wsMocks.emit({ event_type: 'agent_task_progress', agent_task_id: taskId, message: 'late echo' });
    });
    expect(screen.getByText('Agent finished')).toBeTruthy();
    act(() => {
      wsMocks.emit({ event_type: 'agent_task_progress', agent_task_id: 'follow-up-1', root_task_id: taskId, message: 'Continuing' });
    });
    await waitFor(() => expect(screen.getByText('Agent running')).toBeTruthy());
    act(() => {
      wsMocks.emit({ event_type: 'agent_task_result', agent_task_id: 'follow-up-1', root_task_id: taskId, success: false, status: 'failed' });
    });
    await waitFor(() => expect(screen.getByText('Agent failed')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
    expect(bridge.openDetachedAgentTaskWindow).toHaveBeenCalledWith(taskId);

    // Directions stay in the session transcript until the user starts a new conversation.
    expect(screen.getByText('start an agent for overdue work')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(screen.queryByText('start an agent for overdue work')).toBeNull();
    expect(screen.getByText(/Your directions and what came of them stay here/)).toBeTruthy();
  });

  it('keeps the steering transcript across a tab switch and drops Undo for a view that is no longer applied', async () => {
    vi.mocked(lensApi.queryGraphView).mockResolvedValue(sampleResult());
    const submitSpy = vi.spyOn(lensApi, 'submitPensieveAgentPrompt').mockResolvedValue({
      success: true,
      message: 'Showing open items.',
    });

    const firstMount = render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Avigail Soroka permissions follow-up')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Ask Basil about or reshape this view'), { target: { value: 'only open items' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Basil' }));
    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    act(() => {
      wsMocks.emit({
        event_type: 'graph_view_steered',
        reply: 'Filtered to open items.',
        spec: {
          title: 'Open items',
          layout: 'grouped_cards',
          entity_types: ['todo'],
          group_by_mode: 'work_state',
        },
      });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy());

    // Switching BasilBoard tabs unmounts the Pensieve; the transcript survives, but the steered view does not.
    firstMount.unmount();
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('only open items')).toBeTruthy());
    expect(screen.getByText('Filtered to open items.')).toBeTruthy();
    expect(screen.getByText('View updated')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save as view' })).toBeNull();
  });
});
