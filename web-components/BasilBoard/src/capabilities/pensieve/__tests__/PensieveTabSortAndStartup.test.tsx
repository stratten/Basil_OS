import { afterEach, beforeEach, describe, expect, it, vi, type MockedFunction } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PensieveTab from '../PensieveTab';
import * as lensApi from '../pensieveApi';
import { resetPensieveSteeringSession } from '../steering/usePensieveSteeringSession';

vi.mock('../pensieveApi');
vi.mock('@shared/graph/entityGraphApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/graph/entityGraphApi')>()),
  listEntityTypeDefinitions: vi.fn(),
}));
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

import { listEntityTypeDefinitions } from '@shared/graph/entityGraphApi';

const ACTIVITY = { key: 'activity', label: 'Recent activity', value_type: 'date', count: 1 };
const PRIORITY = { key: 'priority', label: 'Priority', value_type: 'number', count: 1 };

function resultFor(spec: lensApi.GraphViewSpec, sortable: lensApi.SortableField[]): lensApi.GraphViewResult {
  return {
    spec: { ...spec, title: 'All Open Work' },
    nodes: [
      {
        id: 'n1',
        entity_type: 'agent_task',
        source_record_id: 'task-root-1',
        display_name: 'Only Task',
        summary: '',
        work_state: 'in_progress',
        waiting_on_user: false,
        owner_session_id: 'task-root-1',
        priority_num: 2,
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
    groups: [{ group_id: 'in_progress', label: 'in_progress', node_ids: ['n1'], open_count: 1, done_count: 0, waiting_on_user_count: 0, total_effort: 0 }],
    stats: { node_count: 1, total_matching_count: 1, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
    coverage_warnings: [],
    sortable_fields: sortable,
  };
}

function choose(triggerName: string, optionName: string) {
  fireEvent.click(screen.getByRole('button', { name: triggerName }));
  fireEvent.click(within(screen.getByRole('listbox', { name: triggerName })).getByRole('option', { name: optionName }));
}

describe('PensieveTab sort, types, and start-up', () => {
  let queryMock: MockedFunction<typeof lensApi.queryGraphView>;
  const lastSpec = () => queryMock.mock.calls[queryMock.mock.calls.length - 1][0];

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    resetPensieveSteeringSession();
    vi.mocked(lensApi.listSavedGraphViews).mockResolvedValue([]);
    queryMock = vi.mocked(lensApi.queryGraphView).mockImplementation((spec) => Promise.resolve(resultFor(spec, [ACTIVITY, PRIORITY])));
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('shows the sort control only for the fields in view, and sends the chosen sort', async () => {
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Only Task')).toBeTruthy());
    expect(queryMock.mock.calls[0][0].sort_by).toBeUndefined();
    choose('Sort by', 'Priority');
    await waitFor(() => expect(lastSpec().sort_by).toBe('priority'));
    expect(lastSpec().sort_dir).toBe('desc');
    fireEvent.click(await screen.findByRole('button', { name: 'Highest first' }));
    await waitFor(() => expect(lastSpec().sort_dir).toBe('asc'));
  });

  it('drops a chosen sort once the result says the field no longer applies', async () => {
    queryMock.mockImplementation((spec) => Promise.resolve(resultFor(spec, spec.sort_by ? [ACTIVITY] : [ACTIVITY, PRIORITY])));
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Only Task')).toBeTruthy());
    choose('Sort by', 'Priority');
    await waitFor(() => expect(queryMock.mock.calls.some((call) => call[0].sort_by === 'priority')).toBe(true));
    await waitFor(() => expect(lastSpec().sort_by).toBeUndefined());
    expect(screen.getByRole('button', { name: 'Sort by' }).textContent).toContain('View order');
  });

  it('hides the sort control when the backend sends no fields', async () => {
    queryMock.mockImplementation((spec) => Promise.resolve({ ...resultFor(spec, []), sortable_fields: undefined }));
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Only Task')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Sort by' })).toBeNull();
  });

  it('can show any entity type, and goes back to the view when asked', async () => {
    vi.mocked(listEntityTypeDefinitions).mockResolvedValue([
      { type_key: 'agent_task', label: 'Agent task', plural_label: 'Agent tasks', description: '', icon_hint: 'tag', is_hub: false, default_layout: 'table', is_builtin: true, entity_count: 4 },
      { type_key: 'client', label: 'Client', plural_label: 'Clients', description: '', icon_hint: 'tag', is_hub: true, default_layout: 'table', is_builtin: false, entity_count: 2 },
    ]);
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Only Task')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Types' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Clients/ }));
    await waitFor(() => expect(lastSpec().entity_types).toContain('client'));
    expect(lastSpec().entity_types).toContain('agent_task');
    fireEvent.click(screen.getByRole('button', { name: "Use the view's types" }));
    await waitFor(() => expect(lastSpec().entity_types).not.toContain('client'));
  });

  it('opens on the stored start-up view, layout, and hide-finished state', async () => {
    window.localStorage.setItem('basil.pensieve.startupPrefs', JSON.stringify({ viewId: 'waiting_on_user', layout: 'table', hideFinished: true }));
    render(<PensieveTab />);
    await waitFor(() => expect(queryMock).toHaveBeenCalled());
    const first = queryMock.mock.calls[0][0];
    expect(first.waiting_on_user_only).toBe(true);
    expect(first.layout).toBe('table');
    expect(first.hide_finished).toBe(true);
  });

  it('opens on the stored start-up saved view once the saved views have loaded', async () => {
    window.localStorage.setItem('basil.pensieve.startupPrefs', JSON.stringify({ viewId: 'saved:sv1' }));
    vi.mocked(lensApi.listSavedGraphViews).mockResolvedValue([
      {
        id: 'sv1',
        name: 'My saved view',
        description: '',
        spec: { title: 'My saved view', layout: 'table', entity_types: ['todo'], group_by_mode: 'entity_type', waiting_on_user_only: true },
        pinned: true,
      } as lensApi.SavedGraphView,
    ]);
    render(<PensieveTab />);
    await waitFor(() => expect(lastSpec().saved_view_id).toBe('sv1'));
    expect(lastSpec().entity_types).toEqual(['todo']);
  });

  it('hides finished items by default but leaves them showing in a saved view whose own states include finished ones', async () => {
    window.localStorage.setItem('basil.pensieve.startupPrefs', JSON.stringify({ viewId: 'saved:done1' }));
    vi.mocked(lensApi.listSavedGraphViews).mockResolvedValue([
      {
        id: 'done1',
        name: 'Done this week',
        description: '',
        spec: { title: 'Done this week', layout: 'table', entity_types: ['todo'], group_by_mode: 'entity_type', work_states: ['done', 'canceled'] },
        pinned: true,
      } as lensApi.SavedGraphView,
    ]);
    render(<PensieveTab />);
    await waitFor(() => expect(lastSpec().saved_view_id).toBe('done1'));
    expect(lastSpec().hide_finished).toBe(false);
    expect(screen.getByRole('button', { name: 'Show finished' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('saves start-up preferences from the dialog for the next launch without moving the open view', async () => {
    render(<PensieveTab />);
    await waitFor(() => expect(screen.getByText('Only Task')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Start-up' }));
    choose('Opens on', 'Waiting on You');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(JSON.parse(window.localStorage.getItem('basil.pensieve.startupPrefs') ?? '{}').viewId).toBe('waiting_on_user');
    expect(lastSpec().waiting_on_user_only).toBeUndefined();
  });
});
