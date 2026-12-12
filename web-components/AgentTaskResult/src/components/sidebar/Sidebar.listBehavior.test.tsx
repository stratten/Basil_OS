// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentState, ScheduledAgentTask } from '../../types';
import { createAgentState } from '../../store/agentStore/stateFactory';
import Sidebar from './Sidebar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const apiMocks = vi.hoisted(() => ({
  listAgentTasks: vi.fn(),
  searchAgentTasks: vi.fn(),
  listScheduledAgentTasks: vi.fn(),
  archiveAgentTask: vi.fn(),
  unarchiveAgentTask: vi.fn(),
  deleteAgentTask: vi.fn(),
}));

const { allAgentsRef } = vi.hoisted(() => ({ allAgentsRef: { current: [] as AgentState[] } }));

vi.mock('../../services/api', () => ({
  ...apiMocks,
  getAgentTaskDetail: vi.fn(),
  getAgentTaskSearchMatches: vi.fn(),
  getPendingFollowUps: vi.fn().mockResolvedValue({ follow_ups: [] }),
  isApiReady: () => true,
  deleteScheduledAgentTask: vi.fn(),
}));

vi.mock('../../store/agentStore', async importOriginal => ({
  ...(await importOriginal<typeof import('../../store/agentStore')>()),
  useAllAgents: () => allAgentsRef.current,
  useSelectAgent: () => () => {},
  agentStore: {
    getSelectedAgentId: () => undefined,
    getAgent: (id: string) => allAgentsRef.current.find(agent => agent.agentTaskId === id),
    removeAgent: vi.fn(),
  },
}));

vi.mock('../../services/bridge', () => ({
  openDetachedAgentTask: vi.fn(),
  startNewAgentTaskCapture: vi.fn(),
}));

function historyRow(id: string, prompt: string) {
  return { id, original_prompt: prompt, timestamp: '2026-08-12T19:00:00.000Z', status: 'completed', result_preview: 'Done', file_count: 0, follow_up_count: 0 };
}

function schedule(id: string, title: string, text: string): ScheduledAgentTask {
  return {
    id,
    title,
    agent_task_text: text,
    schedule_type: 'recurring',
    schedule_config: {},
    timezone: 'UTC',
    is_active: true,
    source_type: 'manual',
    reference_paths: [],
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    run_count: 0,
  };
}

/** A promise a test settles by hand, so it decides in which order two answers arrive. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Sidebar list loading, search, and row actions', () => {
  let container: HTMLDivElement;
  let root: Root;

  const rows = () => Array.from(container.querySelectorAll<HTMLElement>('.sidebar-list .sidebar-row'));
  const rowTitles = () => rows().map(row => row.textContent ?? '');
  const searchInput = () => container.querySelector<HTMLInputElement>('.sidebar-search-input')!;
  const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!;
  const press = async (element: Element) => act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

  async function renderSidebar() {
    await act(async () => {
      root.render(
        <Sidebar
          isExpanded
          canLoadData
          onToggle={() => {}}
          onViewHistoricalAgentTask={() => {}}
          onViewAgentTask={() => {}}
          onViewScheduledAgentTask={() => {}}
          onCreateScheduledAgentTask={() => {}}
        />,
      );
    });
  }

  beforeEach(() => {
    allAgentsRef.current = [];
    apiMocks.listAgentTasks.mockReset().mockResolvedValue({
      agentTasks: [historyRow('task-a', 'Plan the Lisbon trip'), historyRow('task-b', 'Lisbon weather')],
      total_count: 2,
      has_more: false,
    });
    apiMocks.searchAgentTasks.mockReset().mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
    apiMocks.listScheduledAgentTasks.mockReset().mockResolvedValue({ agent_tasks: [] });
    apiMocks.archiveAgentTask.mockReset().mockResolvedValue(undefined);
    apiMocks.unarchiveAgentTask.mockReset().mockResolvedValue(undefined);
    apiMocks.deleteAgentTask.mockReset().mockResolvedValue(undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('shows the answer to the newest search even when an older search answers last', async () => {
    const slow = deferred<{ agentTasks: ReturnType<typeof historyRow>[]; total_count: number; has_more: boolean }>();
    const fast = deferred<{ agentTasks: ReturnType<typeof historyRow>[]; total_count: number; has_more: boolean }>();
    apiMocks.searchAgentTasks.mockReset().mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    await renderSidebar();
    await vi.waitFor(() => expect(rows().length).toBe(2));

    setInputValue(searchInput(), 'lis');
    await vi.waitFor(() => expect(apiMocks.searchAgentTasks).toHaveBeenCalledTimes(1));
    setInputValue(searchInput(), 'lisbon w');
    await vi.waitFor(() => expect(apiMocks.searchAgentTasks).toHaveBeenCalledTimes(2));

    await act(async () => fast.resolve({ agentTasks: [historyRow('task-b', 'Lisbon weather')], total_count: 1, has_more: false }));
    await vi.waitFor(() => expect(rowTitles()).toHaveLength(1));
    await act(async () => slow.resolve({ agentTasks: [historyRow('task-a', 'Plan the Lisbon trip'), historyRow('task-z', 'Lisbon old')], total_count: 2, has_more: false }));

    expect(rowTitles()).toHaveLength(1);
    expect(rowTitles()[0]).toContain('Lisbon weather');
  });

  it('empties the list when the view changes, so a slow load never shows the previous list under the new heading', async () => {
    const archived = deferred<{ agentTasks: ReturnType<typeof historyRow>[]; total_count: number; has_more: boolean }>();
    await renderSidebar();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    apiMocks.listAgentTasks.mockReset().mockReturnValue(archived.promise);

    await press(button('button[aria-label="Archived"]'));

    expect(container.querySelector('.sidebar-header-title')?.textContent).toBe('Archived');
    expect(rows()).toHaveLength(0);
    await act(async () => archived.resolve({ agentTasks: [historyRow('arch-1', 'Old notes')], total_count: 1, has_more: false }));
    await vi.waitFor(() => expect(rowTitles()[0]).toContain('Old notes'));
  });

  it('narrows the scheduled list in place as the reader types, and restores it when the box is cleared', async () => {
    apiMocks.listScheduledAgentTasks.mockReset().mockResolvedValue({
      agent_tasks: [schedule('s-1', 'Weekly inbox summary', 'Summarize mail'), schedule('s-2', 'Monthly invoices', 'Collect invoices')],
    });
    await renderSidebar();
    await press(button('button[title="View scheduled tasks"]'));
    await vi.waitFor(() => expect(rows()).toHaveLength(2));

    setInputValue(searchInput(), 'invoices');
    expect(rows()).toHaveLength(1);
    expect(rowTitles()[0]).toContain('Monthly invoices');

    setInputValue(searchInput(), '');
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
  });

  it('uses the placeholder of the list that is shown', async () => {
    await renderSidebar();
    expect(searchInput().placeholder).toBe('Search tasks...');
    await press(button('button[aria-label="Archived"]'));
    expect(searchInput().placeholder).toBe('Search archived...');
    await press(button('button[aria-label="Back to tasks"]'));
    await press(button('button[title="View scheduled tasks"]'));
    expect(searchInput().placeholder).toBe('Search scheduled...');
  });

  it('takes the delete confirmation away again when the delete fails, instead of leaving the row stuck on it', async () => {
    apiMocks.deleteAgentTask.mockReset().mockRejectedValue(new Error('backend down'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderSidebar();
    await vi.waitFor(() => expect(rows().length).toBe(2));

    act(() => {
      rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    const remove = Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item')).find(item => item.textContent === 'Delete');
    await press(remove!);
    expect(container.querySelector('.sidebar-row--confirm-delete')).not.toBeNull();

    const confirm = Array.from(container.querySelectorAll<HTMLButtonElement>('.sidebar-row--confirm-delete button')).find(item => item.textContent === 'Delete');
    await press(confirm!);

    await vi.waitFor(() => expect(apiMocks.deleteAgentTask).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(container.querySelector('.sidebar-row--confirm-delete')).toBeNull());
    expect(rows()).toHaveLength(2);
    logged.mockRestore();
  });

  it('keeps a chain archived this session out of Tasks, and returns it the moment its agent is working again', async () => {
    const finished: AgentState = { ...createAgentState('live-1', 'Draft the memo'), status: 'completed' };
    allAgentsRef.current = [finished];
    apiMocks.listAgentTasks.mockReset().mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
    await renderSidebar();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));

    act(() => {
      rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    const archive = Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item')).find(item => item.textContent === 'Archive');
    await press(archive!);
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    expect(apiMocks.archiveAgentTask).toHaveBeenCalledWith('live-1');

    allAgentsRef.current = [{ ...finished, status: 'processing' }];
    await renderSidebar();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rowTitles()[0]).toContain('Draft the memo');
  });
});
