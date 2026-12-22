import { afterEach, beforeEach, describe, expect, it, vi, type MockedFunction } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PensieveTab from '../PensieveTab';
import * as lensApi from '../pensieveApi';
import { resetPensieveSteeringSession } from '../steering/usePensieveSteeringSession';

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
    subscribe: vi.fn(() => () => undefined),
    onConnect: vi.fn(() => () => undefined),
  },
}));

const STORAGE_KEY = 'basil.pensieve.userViewControls';

function sampleResult(): lensApi.GraphViewResult {
  return {
    spec: {
      title: 'All Open Work',
      layout: 'grouped_cards',
      entity_types: ['agent_task'],
      work_states: ['open', 'in_progress', 'waiting_user', 'waiting_external'],
      group_by_mode: 'work_state',
    },
    nodes: [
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
      { group_id: 'in_progress', label: 'in_progress', node_ids: ['n2'], open_count: 1, done_count: 0, waiting_on_user_count: 0, total_effort: 0 },
    ],
    stats: { node_count: 1, total_matching_count: 1, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
    coverage_warnings: [],
  };
}

function choose(triggerName: string, optionName: string) {
  fireEvent.click(screen.getByRole('button', { name: triggerName }));
  fireEvent.click(within(screen.getByRole('listbox', { name: triggerName })).getByRole('option', { name: optionName }));
}

describe('PensieveTab user filters and highlights', () => {
  let queryMock: MockedFunction<typeof lensApi.queryGraphView>;
  const lastSpec = () => queryMock.mock.calls[queryMock.mock.calls.length - 1][0];

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    resetPensieveSteeringSession();
    vi.mocked(lensApi.listSavedGraphViews).mockResolvedValue([]);
    queryMock = vi.mocked(lensApi.queryGraphView).mockImplementation(() => Promise.resolve(sampleResult()));
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('sends the view unchanged until the user sets something, and shows a plain Filters button', async () => {
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Unrelated Open Task')).toBeTruthy());
    const first = queryMock.mock.calls[0][0];
    expect(first.min_priority).toBeUndefined();
    expect(first.decision_pending_only).toBeUndefined();
    expect(first.render_rules).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy();
  });

  it('applies chosen filters to the query, counts them on the button, and reloads once', async () => {
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Unrelated Open Task')).toBeTruthy());
    const callsBefore = queryMock.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Waiting on you' }));
    choose('Minimum priority', '3 or above');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(lastSpec().min_priority).toBe(3));
    expect(lastSpec().work_states).toEqual(['waiting_user']);
    expect(screen.getByRole('button', { name: 'Filters (2)' }).getAttribute('class')).toContain('pensieve-btn--active');
    expect(queryMock.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('adds the user\'s highlight as a render rule on the query, after any rule the view already has', async () => {
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Unrelated Open Task')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(lastSpec().render_rules?.length).toBe(1));
    const [rule] = lastSpec().render_rules ?? [];
    expect(rule.id).toMatch(/^user:/);
    expect(rule.when).toEqual({ priority_gte: 3 });
    expect(rule.style).toEqual({ glow: 'soft' });
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeTruthy();
  });

  it('keeps the filters when the tab is opened again', async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      scope: { workStates: [], waitingOnUserOnly: false, decisionPendingOnly: true, minPriority: null, minSeverity: 2, activeWithinDays: null },
      highlights: [],
    }));
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Unrelated Open Task')).toBeTruthy());
    expect(queryMock.mock.calls[0][0].decision_pending_only).toBe(true);
    expect(queryMock.mock.calls[0][0].min_severity).toBe(2);
    expect(screen.getByRole('button', { name: 'Filters (2)' })).toBeTruthy();
  });

  it('shows a removable chip for each filter, reloads without a removed one, and clears everything', async () => {
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Unrelated Open Task')).toBeTruthy());
    expect(screen.queryByRole('group', { name: 'Your filters and highlights' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    choose('Minimum priority', '3 or above');
    choose('Minimum severity', '2 or above');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const group = await screen.findByRole('group', { name: 'Your filters and highlights' });
    expect(within(group).getByText('Priority 3 or above')).toBeTruthy();
    expect(within(group).getByText('Severity 2 or above')).toBeTruthy();

    fireEvent.click(within(group).getByRole('button', { name: 'Remove Priority 3 or above' }));
    await waitFor(() => expect(lastSpec().min_priority).toBeUndefined());
    expect(lastSpec().min_severity).toBe(2);
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit filters' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Your filters and highlights' })).toBeNull());
    expect(lastSpec().min_severity).toBeUndefined();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('discards a draft on Cancel and clears everything on Reset then Apply', async () => {
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Unrelated Open Task')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Waiting on you' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Waiting on you' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeTruthy());
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filters (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy());
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(lastSpec().work_states).toEqual(['open', 'in_progress', 'waiting_user', 'waiting_external']);
  });
});
