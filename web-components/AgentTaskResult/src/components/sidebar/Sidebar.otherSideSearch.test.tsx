// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentState } from '../../types';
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
    getAgent: () => undefined,
    removeAgent: vi.fn(),
  },
}));

vi.mock('../../services/bridge', () => ({
  openDetachedAgentTask: vi.fn(),
  startNewAgentTaskCapture: vi.fn(),
}));

function historyRow(id: string, prompt: string) {
  return {
    id,
    original_prompt: prompt,
    timestamp: '2026-08-12T19:00:00.000Z',
    status: 'completed',
    result_preview: 'Done',
    file_count: 0,
    follow_up_count: 0,
  };
}

const TASK_ROWS = [historyRow('task-a', 'Plan the Lisbon trip'), historyRow('task-b', 'Lisbon weather')];
const ARCHIVED_ROWS = [historyRow('arch-c', 'Old Lisbon hotel notes')];

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Sidebar search of the other list', () => {
  let container: HTMLDivElement;
  let root: Root;
  let taskResults: typeof TASK_ROWS;
  let archivedResults: typeof ARCHIVED_ROWS;

  const searchInput = () => container.querySelector<HTMLInputElement>('.sidebar-search-input')!;
  const offerButton = () => container.querySelector<HTMLButtonElement>('.sidebar-other-side__offer');
  const section = () => container.querySelector<HTMLElement>('section.sidebar-other-side');
  const sectionRows = () => Array.from(section()?.querySelectorAll<HTMLElement>('.sidebar-row') ?? []);
  const archivedToggle = () => container.querySelector<HTMLButtonElement>('button[aria-label="Back to tasks"], button[aria-label="Archived"]')!;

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

  async function searchFor(value: string) {
    setInputValue(searchInput(), value);
    await vi.waitFor(() => expect(offerButton()).not.toBeNull());
  }

  beforeEach(() => {
    taskResults = TASK_ROWS;
    archivedResults = ARCHIVED_ROWS;
    allAgentsRef.current = [];
    const respond = (archived: boolean) => ({
      agentTasks: archived ? archivedResults : taskResults,
      total_count: 1,
      has_more: false,
    });
    apiMocks.listAgentTasks.mockReset().mockImplementation(async (_l: number, _o: number, _s: unknown, options?: { archived?: boolean }) => respond(Boolean(options?.archived)));
    apiMocks.searchAgentTasks.mockReset().mockImplementation(async (_q: string, _l: number, _o: number, options?: { archived?: boolean }) => respond(Boolean(options?.archived)));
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

  it('offers nothing until a search has been typed and has finished', async () => {
    await renderSidebar();
    await vi.waitFor(() => expect(container.querySelectorAll('.sidebar-row').length).toBe(2));
    expect(offerButton()).toBeNull();

    setInputValue(searchInput(), 'lisbon');
    expect(offerButton()).toBeNull();
    await vi.waitFor(() => expect(offerButton()).not.toBeNull());
    expect(offerButton()?.textContent).toBe('Search archived too');

    setInputValue(searchInput(), '');
    expect(offerButton()).toBeNull();
  });

  it('appends the archived matches under their own heading, searched with the same query', async () => {
    await renderSidebar();
    await searchFor('lisbon');

    await act(async () => { offerButton()!.click(); });

    await vi.waitFor(() => expect(sectionRows().length).toBe(1));
    expect(apiMocks.searchAgentTasks).toHaveBeenLastCalledWith('lisbon', 300, 0, { archived: true });
    expect(section()?.querySelector('.sidebar-other-side__heading-text')?.textContent).toBe('Archived matches');
    expect(section()?.querySelector('.sidebar-other-side__heading-count')?.textContent).toBe('1');
    expect(section()?.textContent).toContain('Old Lisbon hotel notes');
    expect(offerButton()).toBeNull();
    // The shown rows are untouched and come first.
    const all = Array.from(container.querySelectorAll<HTMLElement>('.sidebar-row')).map(row => row.getAttribute('data-flip-key'));
    expect(all).toEqual(['task-a', 'task-b', 'arch-c']);
  });

  it('says when the other list has no matches', async () => {
    archivedResults = [];
    await renderSidebar();
    await searchFor('lisbon');

    await act(async () => { offerButton()!.click(); });

    await vi.waitFor(() => expect(section()).not.toBeNull());
    expect(section()?.textContent).toContain('No matches in archived');
  });

  it('shows an error with Retry when the other search fails, and Retry searches again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderSidebar();
    await searchFor('lisbon');
    apiMocks.searchAgentTasks.mockRejectedValueOnce(new Error('offline'));

    await act(async () => { offerButton()!.click(); });
    await vi.waitFor(() => expect(container.querySelector('.sidebar-other-side[role="alert"]')).not.toBeNull());
    expect(container.textContent).toContain('Could not search archived');

    const retry = container.querySelector<HTMLButtonElement>('.sidebar-other-side[role="alert"] button')!;
    await act(async () => { retry.click(); });
    await vi.waitFor(() => expect(sectionRows().length).toBe(1));
    vi.restoreAllMocks();
  });

  it('forgets the other list as soon as the query changes, and offers again once the new search finishes', async () => {
    await renderSidebar();
    await searchFor('lisbon');
    await act(async () => { offerButton()!.click(); });
    await vi.waitFor(() => expect(sectionRows().length).toBe(1));

    setInputValue(searchInput(), 'lisbon trip');

    expect(section()).toBeNull();
    await vi.waitFor(() => expect(offerButton()).not.toBeNull());
  });

  it('offers to search the shown list as well when the Archived list is open', async () => {
    await renderSidebar();
    await act(async () => { archivedToggle().click(); });
    await vi.waitFor(() => expect(container.querySelectorAll('.sidebar-row').length).toBe(1));

    await searchFor('lisbon');
    expect(offerButton()?.textContent).toBe('Search active too');
    await act(async () => { offerButton()!.click(); });

    await vi.waitFor(() => expect(sectionRows().length).toBe(2));
    expect(apiMocks.searchAgentTasks).toHaveBeenLastCalledWith('lisbon', 300, 0, { archived: false });
    expect(section()?.querySelector('.sidebar-other-side__heading-text')?.textContent).toBe('Active matches');
  });

  it('keeps the offer when the shown list has no matches, with an honest empty message', async () => {
    taskResults = [];
    await renderSidebar();
    setInputValue(searchInput(), 'zzz');
    await vi.waitFor(() => expect(offerButton()).not.toBeNull());

    expect(container.textContent).toContain('No tasks match');
    expect(container.textContent).not.toContain('No tasks yet');
  });

  it('restores an archived match from its context menu, removes it from the section, and searches again', async () => {
    await renderSidebar();
    await searchFor('lisbon');
    await act(async () => { offerButton()!.click(); });
    await vi.waitFor(() => expect(sectionRows().length).toBe(1));
    const searchesBefore = apiMocks.searchAgentTasks.mock.calls.length;

    act(() => {
      sectionRows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    const menuItems = Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item'));
    const restore = menuItems.find(item => item.textContent === 'Unarchive');
    expect(restore).toBeDefined();
    expect(menuItems.some(item => item.textContent === 'Archive')).toBe(false);

    taskResults = [...TASK_ROWS, ARCHIVED_ROWS[0]];
    archivedResults = [];
    await act(async () => { restore!.click(); });

    expect(apiMocks.unarchiveAgentTask).toHaveBeenCalledWith('arch-c');
    await vi.waitFor(() => expect(sectionRows().length).toBe(0));
    await vi.waitFor(() => expect(apiMocks.searchAgentTasks.mock.calls.length).toBeGreaterThan(searchesBefore));
    await vi.waitFor(() => expect(container.querySelector('.sidebar-row[data-flip-key="arch-c"]')).not.toBeNull());
  });

  it('archives a task match from the Archived list, so the context menu says Archive there', async () => {
    await renderSidebar();
    await act(async () => { archivedToggle().click(); });
    await vi.waitFor(() => expect(container.querySelectorAll('.sidebar-row').length).toBe(1));
    await searchFor('lisbon');
    await act(async () => { offerButton()!.click(); });
    await vi.waitFor(() => expect(sectionRows().length).toBe(2));

    act(() => {
      sectionRows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    const archive = Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item')).find(item => item.textContent === 'Archive');
    expect(archive).toBeDefined();
    await act(async () => { archive!.click(); });

    expect(apiMocks.archiveAgentTask).toHaveBeenCalledWith('task-a');
  });

  it('removes a deleted match from the section', async () => {
    await renderSidebar();
    await searchFor('lisbon');
    await act(async () => { offerButton()!.click(); });
    await vi.waitFor(() => expect(sectionRows().length).toBe(1));

    act(() => {
      sectionRows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    const remove = Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item')).find(item => item.textContent === 'Delete');
    await act(async () => { remove!.click(); });
    const confirm = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Delete');
    await act(async () => { confirm!.click(); });

    expect(apiMocks.deleteAgentTask).toHaveBeenCalledWith('arch-c');
    await vi.waitFor(() => expect(sectionRows().length).toBe(0));
    expect(section()?.textContent).toContain('No matches in archived');
  });
});
