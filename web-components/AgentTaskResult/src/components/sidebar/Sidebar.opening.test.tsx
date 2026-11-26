// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentState } from '../../types';
import { clearSearchFocus } from '@shared/search/searchFocusStore';
import { clearHistoryResultCache } from './loadHistoryResult';
import Sidebar from './Sidebar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { listAgentTasks, searchAgentTasks, listScheduledAgentTasks, getAgentTaskDetail, getAgentTaskSearchMatches } = vi.hoisted(() => ({
  listAgentTasks: vi.fn(),
  searchAgentTasks: vi.fn(),
  listScheduledAgentTasks: vi.fn(),
  getAgentTaskDetail: vi.fn(),
  getAgentTaskSearchMatches: vi.fn(),
}));

const { allAgentsRef } = vi.hoisted(() => ({ allAgentsRef: { current: [] as AgentState[] } }));

vi.mock('../../services/api', () => ({
  archiveAgentTask: vi.fn(),
  unarchiveAgentTask: vi.fn(),
  searchAgentTasks,
  deleteAgentTask: vi.fn(),
  getAgentTaskDetail,
  getAgentTaskSearchMatches,
  getPendingFollowUps: vi.fn().mockResolvedValue({ follow_ups: [] }),
  isApiReady: () => true,
  listAgentTasks,
  listScheduledAgentTasks,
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
    follow_up_count: 3,
  };
}

function detailFor(id: string) {
  return {
    id,
    original_prompt: `Prompt ${id}`,
    transcribed_prompt: `Prompt ${id}`,
    timestamp: '2026-08-12T19:00:00.000Z',
    status: 'completed',
    files: [],
    reference_paths: [],
    follow_ups: [],
  };
}

type Pending = { id: string; resolve: () => void; reject: (error: Error) => void };

describe('Sidebar while a finished task is opening', () => {
  let container: HTMLDivElement;
  let root: Root;
  let pending: Pending[];
  const onViewHistoricalAgentTask = vi.fn();

  const rows = () => Array.from(container.querySelectorAll<HTMLElement>('.sidebar-row'));
  const slide = (index: number) => rows()[index].querySelector<HTMLElement>('.agent-task-row__slide')!;
  const clickRow = (index: number) => act(() => { slide(index).click(); });
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  // The task is requested a moment after the click, so wait until that request exists before answering it.
  const requested = (index: number) => vi.waitFor(() => expect(pending[index]).toBeDefined());
  const finish = async (index: number) => {
    await requested(index);
    pending[index].resolve();
    await settle();
  };

  beforeEach(async () => {
    clearSearchFocus();
    clearHistoryResultCache();
    allAgentsRef.current = [];
    pending = [];
    onViewHistoricalAgentTask.mockReset();
    getAgentTaskSearchMatches.mockReset();
    getAgentTaskDetail.mockReset().mockImplementation((id: string) => new Promise((resolve, reject) => {
      pending.push({ id, resolve: () => resolve(detailFor(id)), reject });
    }));
    const response = {
      agentTasks: [historyRow('chain-a', 'Plan the Lisbon trip'), historyRow('chain-b', 'Lisbon weather')],
      total_count: 2,
      has_more: false,
    };
    listAgentTasks.mockReset().mockResolvedValue(response);
    searchAgentTasks.mockReset().mockResolvedValue(response);
    listScheduledAgentTasks.mockReset().mockResolvedValue({ agent_tasks: [] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <Sidebar
          isExpanded
          canLoadData
          onToggle={() => {}}
          onViewHistoricalAgentTask={onViewHistoricalAgentTask}
          onViewAgentTask={() => {}}
          onViewScheduledAgentTask={() => {}}
          onCreateScheduledAgentTask={() => {}}
        />,
      );
    });
    await vi.waitFor(() => expect(rows().length).toBe(2));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    clearSearchFocus();
  });

  it('shows the clicked row as opening until the task arrives, then opens it and clears the row', async () => {
    clickRow(0);

    expect(rows()[0].textContent).toContain('Opening…');
    expect(slide(0).getAttribute('aria-busy')).toBe('true');
    expect(rows()[1].textContent).not.toContain('Opening…');
    expect(slide(1).getAttribute('aria-busy')).toBeNull();
    expect(onViewHistoricalAgentTask).not.toHaveBeenCalled();

    await finish(0);

    expect(onViewHistoricalAgentTask).toHaveBeenCalledTimes(1);
    expect(rows()[0].textContent).not.toContain('Opening…');
    expect(slide(0).getAttribute('aria-busy')).toBeNull();
  });

  it('ignores a repeat click on a row that is already opening', async () => {
    clickRow(0);
    clickRow(0);
    clickRow(0);
    await requested(0);
    await settle();

    expect(getAgentTaskDetail).toHaveBeenCalledTimes(1);

    await finish(0);
    expect(onViewHistoricalAgentTask).toHaveBeenCalledTimes(1);
  });

  it('lets the row be clicked again after it has opened', async () => {
    clickRow(0);
    await finish(0);
    clickRow(0);
    await requested(1);
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(2);
    expect(rows()[0].textContent).toContain('Opening…');
    await finish(1);
  });

  it('follows the latest click: an earlier task that arrives late neither opens nor clears the newer row', async () => {
    clickRow(0);
    clickRow(1);
    expect(rows()[0].textContent).not.toContain('Opening…');
    expect(rows()[1].textContent).toContain('Opening…');

    await requested(1);
    await finish(0);
    expect(onViewHistoricalAgentTask).not.toHaveBeenCalled();
    expect(rows()[1].textContent).toContain('Opening…');

    await finish(1);
    expect(onViewHistoricalAgentTask).toHaveBeenCalledTimes(1);
    expect(onViewHistoricalAgentTask.mock.calls[0][0].agentTaskId).toBe('chain-b');
    expect(rows()[1].textContent).not.toContain('Opening…');
  });

  it('clears the row when the task cannot be loaded, and lets the user try again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    clickRow(0);
    expect(rows()[0].textContent).toContain('Opening…');

    await requested(0);
    pending[0].reject(new Error('503'));
    await settle();

    expect(rows()[0].textContent).not.toContain('Opening…');
    expect(onViewHistoricalAgentTask).not.toHaveBeenCalled();

    clickRow(0);
    await requested(1);
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(2);
    expect(rows()[0].textContent).toContain('Opening…');
    await finish(1);
    expect(onViewHistoricalAgentTask).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
