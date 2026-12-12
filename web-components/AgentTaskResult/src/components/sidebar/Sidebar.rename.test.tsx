// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentState } from '../../types';
import { createAgentState } from '../../store/agentStore/stateFactory';
import { notifyTaskRenamed } from '../../store/taskRename';
import Sidebar from './Sidebar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const apiMocks = vi.hoisted(() => ({
  listAgentTasks: vi.fn(),
  searchAgentTasks: vi.fn(),
  listScheduledAgentTasks: vi.fn(),
  archiveAgentTask: vi.fn(),
  unarchiveAgentTask: vi.fn(),
  deleteAgentTask: vi.fn(),
  renameAgentTask: vi.fn(),
}));

const { allAgentsRef, renameAgentInStore } = vi.hoisted(() => ({
  allAgentsRef: { current: [] as AgentState[] },
  renameAgentInStore: vi.fn(),
}));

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
    renameAgentTask: renameAgentInStore,
  },
}));

vi.mock('../../services/bridge', () => ({
  openDetachedAgentTask: vi.fn(),
  startNewAgentTaskCapture: vi.fn(),
}));

function historyRow(id: string, title: string) {
  return { id, title, original_prompt: `Prompt for ${title}`, timestamp: '2026-08-12T19:00:00.000Z', status: 'completed', result_preview: 'Done', file_count: 0, follow_up_count: 0 };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Renaming a task from its row', () => {
  let container: HTMLDivElement;
  let root: Root;

  const titles = () => Array.from(container.querySelectorAll('.agent-task-row__title')).map(node => node.textContent ?? '');
  const field = () => container.querySelector<HTMLInputElement>('.agent-task-row__rename-input');
  const menuItem = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item')).find(item => item.textContent === label);

  async function openRenameFor(rowIndex: number) {
    await act(async () => {
      container.querySelectorAll<HTMLElement>('.sidebar-list .sidebar-row')[rowIndex].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    });
    await act(async () => { menuItem('Rename')?.click(); });
  }

  const type = async (value: string, key: 'Enter' | 'Escape' = 'Enter') => {
    setInputValue(field()!, value);
    await act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  };

  beforeEach(async () => {
    allAgentsRef.current = [];
    renameAgentInStore.mockReset();
    apiMocks.listAgentTasks.mockReset().mockResolvedValue({ agentTasks: [historyRow('a', 'Alpha'), historyRow('b', 'Beta')], total_count: 2, has_more: false });
    apiMocks.searchAgentTasks.mockReset();
    apiMocks.listScheduledAgentTasks.mockReset().mockResolvedValue({ agent_tasks: [] });
    apiMocks.renameAgentTask.mockReset().mockImplementation(async (_id: string, title: string) => ({ success: true, title }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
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
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('opens a field holding the current title from the Rename menu item, and the menu closes', async () => {
    await openRenameFor(0);
    expect(field()).not.toBeNull();
    expect(['Alpha', 'Beta']).toContain(field()!.value);
    expect(container.querySelector('.context-menu')).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it('saves the typed title with Enter, shows it on the row, and closes the field', async () => {
    await openRenameFor(0);
    const renamed = field()!.value;
    await type('  Quarterly   plan ');

    expect(apiMocks.renameAgentTask).toHaveBeenCalledWith(expect.any(String), 'Quarterly plan');
    expect(field()).toBeNull();
    expect(titles()).toContain('Quarterly plan');
    expect(titles()).not.toContain(renamed);
    expect(renameAgentInStore).toHaveBeenCalledWith(expect.any(String), 'Quarterly plan');
  });

  it('puts back the old title and sends nothing when the rename is canceled with Escape or left unchanged', async () => {
    await openRenameFor(0);
    const original = field()!.value;
    await type('Something else', 'Escape');
    expect(field()).toBeNull();
    expect(titles()).toContain(original);
    expect(apiMocks.renameAgentTask).not.toHaveBeenCalled();

    await openRenameFor(0);
    await type(original);
    expect(field()).toBeNull();
    expect(apiMocks.renameAgentTask).not.toHaveBeenCalled();
  });

  it('refuses a blank title with a reason, keeps the field open, and sends nothing', async () => {
    await openRenameFor(0);
    await type('   ');
    expect(field()).not.toBeNull();
    expect(container.querySelector('.agent-task-row__rename-error')?.textContent).toBe('Enter a name for this task.');
    expect(apiMocks.renameAgentTask).not.toHaveBeenCalled();
  });

  it('keeps the field and the typed title open with an error when the save fails, and saves on a second try', async () => {
    apiMocks.renameAgentTask.mockRejectedValueOnce(new Error('offline'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await openRenameFor(0);
    await type('Second name');
    expect(field()).not.toBeNull();
    expect(field()!.value).toBe('Second name');
    expect(container.querySelector('.agent-task-row__rename-error')?.textContent).toBe('Could not rename this task. Try again.');

    await act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(apiMocks.renameAgentTask).toHaveBeenCalledTimes(2);
    expect(field()).toBeNull();
    expect(titles()).toContain('Second name');
    errorSpy.mockRestore();
  });

  it('keeps the field open and sends nothing when it is clicked or Space is pressed inside it', async () => {
    await openRenameFor(0);
    const input = field()!;
    await act(async () => { input.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); });
    expect(field()).not.toBeNull();
    expect(apiMocks.renameAgentTask).not.toHaveBeenCalled();
  });

  it('shows a rename made elsewhere on the matching row without a reload', async () => {
    await act(async () => { notifyTaskRenamed({ rootTaskId: 'b', title: 'Renamed in another window' }); });
    expect(titles()).toContain('Renamed in another window');
    expect(apiMocks.listAgentTasks).toHaveBeenCalledTimes(1);
  });

  it('starts a live task rename from its full title rather than the shortened row text', async () => {
    const longTitle = 'Quarterly revenue reconciliation for the northern region including late invoices';
    allAgentsRef.current = [{ ...createAgentState('live-1', 'Running now'), status: 'processing' as const, taskTitle: longTitle }];
    await act(async () => { root.render(
      <Sidebar
        isExpanded
        canLoadData
        onToggle={() => {}}
        onViewHistoricalAgentTask={() => {}}
        onViewAgentTask={() => {}}
        onViewScheduledAgentTask={() => {}}
        onCreateScheduledAgentTask={() => {}}
      />,
    ); });
    const liveIndex = Array.from(container.querySelectorAll('.sidebar-list .sidebar-row')).findIndex(row => row.textContent?.includes('Quarterly revenue'));
    await openRenameFor(liveIndex);
    expect(field()!.value).toBe(longTitle);
  });
});
