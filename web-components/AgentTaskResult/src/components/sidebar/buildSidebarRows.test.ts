import { describe, expect, it, vi } from 'vitest';
import type { AgentTaskListItem, ScheduledAgentTask } from '../../types';
import { createAgentState } from '../../store/agentStore/stateFactory';
import { buildSidebarRows, type SidebarRowsInput } from './buildSidebarRows';
import { EMPTY_SIDEBAR_FILTERS } from './sidebarFilters';

function task(id: string, prompt: string): AgentTaskListItem {
  return {
    id,
    original_prompt: prompt,
    title: prompt,
    timestamp: '2026-12-01T10:00:00Z',
    status: 'completed',
    result_preview: 'Done',
    file_count: 0,
    follow_up_count: 0,
  };
}

const schedule: ScheduledAgentTask = {
  id: 'schedule-1',
  title: 'Weekly summary',
  agent_task_text: 'Summarize my inbox',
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

function actions(): SidebarRowsInput['actions'] {
  return {
    selectAgent: vi.fn(),
    selectHistoryId: vi.fn(),
    requestDelete: vi.fn(),
    confirmDelete: vi.fn(),
    confirmDeleteScheduled: vi.fn(),
    cancelDelete: vi.fn(),
    archiveChain: vi.fn(),
    unarchiveChain: vi.fn(),
    moveOtherSideRow: vi.fn(),
    detachAgentTask: vi.fn(),
    cancelAgentTask: vi.fn(),
    openContextMenuForId: vi.fn(),
    openOtherSideContextMenu: vi.fn(),
    viewScheduledAgentTask: vi.fn(),
    toggleScheduled: vi.fn(),
    renameTask: vi.fn().mockResolvedValue(null),
    cancelRename: vi.fn(),
  };
}

function input(overrides: Partial<SidebarRowsInput> = {}): SidebarRowsInput {
  return {
    viewMode: 'history',
    isSearchActive: false,
    filters: EMPTY_SIDEBAR_FILTERS,
    filtersActive: false,
    filteredBackendIds: new Set(),
    allAgents: [],
    sessionArchivedRootIds: new Set(),
    history: [task('a', 'Alpha'), task('b', 'Beta')],
    otherSideItems: [task('x', 'Archived match')],
    scheduled: [schedule],
    activeIds: new Set(),
    openingId: null,
    pendingDeleteId: null,
    renamingId: null,
    pendingFollowUps: {},
    actions: actions(),
    ...overrides,
  };
}

describe('buildSidebarRows', () => {
  it('builds the shown rows from the history and the other list from its matches', () => {
    const { unifiedItems, otherSideRows } = buildSidebarRows(input());
    expect(unifiedItems.map(row => row.id).sort()).toEqual(['a', 'b']);
    expect(otherSideRows.map(row => row.id)).toEqual(['x']);
  });

  it('gives the shown rows the list\'s own archive action and the other list\'s matches the opposite one', () => {
    const inTasks = buildSidebarRows(input());
    expect(inTasks.unifiedItems[0].archiveLabel).toBe('Archive');
    expect(inTasks.otherSideRows[0].archiveLabel).toBe('Unarchive');

    const inArchived = buildSidebarRows(input({ viewMode: 'archived' }));
    expect(inArchived.unifiedItems[0].archiveLabel).toBe('Unarchive');
    expect(inArchived.otherSideRows[0].archiveLabel).toBe('Archive');
  });

  it('routes each list\'s archive action and context menu to the matching handler', () => {
    const a = actions();
    const { unifiedItems, otherSideRows } = buildSidebarRows(input({ actions: a }));
    unifiedItems[0].onArchive?.(unifiedItems[0].id);
    expect(a.archiveChain).toHaveBeenCalledTimes(1);
    expect(a.moveOtherSideRow).not.toHaveBeenCalled();
    otherSideRows[0].onArchive?.('x');
    expect(a.moveOtherSideRow).toHaveBeenCalledWith('x');
  });

  it('merges live store agents into Tasks but never into Archived', () => {
    const live = { ...createAgentState('live-1', 'Running now'), status: 'processing' as const };
    const inTasks = buildSidebarRows(input({ allAgents: [live], activeIds: new Set(['live-1']) }));
    expect(inTasks.unifiedItems.map(row => row.id)).toContain('live-1');
    const inArchived = buildSidebarRows(input({ viewMode: 'archived', allAgents: [live], activeIds: new Set(['live-1']) }));
    expect(inArchived.unifiedItems.map(row => row.id)).not.toContain('live-1');
  });

  it('keeps a chain archived this session out of Tasks', () => {
    const live = { ...createAgentState('live-1', 'Running now'), status: 'processing' as const };
    const rows = buildSidebarRows(input({ allAgents: [live], sessionArchivedRootIds: new Set(['live-1']) }));
    expect(rows.unifiedItems.map(row => row.id)).not.toContain('live-1');
  });

  it('marks only the pending row for delete confirmation and wires its buttons, in both lists', () => {
    const a = actions();
    const { unifiedItems, otherSideRows } = buildSidebarRows(input({ pendingDeleteId: 'a', actions: a }));
    expect(unifiedItems.find(row => row.id === 'a')?.isPendingDelete).toBe(true);
    expect(unifiedItems.find(row => row.id === 'b')?.isPendingDelete).toBe(false);
    expect(otherSideRows[0].isPendingDelete).toBe(false);
    unifiedItems[0].onConfirmDelete?.('a');
    unifiedItems[0].onCancelDeleteRequest?.(unifiedItems[0].id);
    expect(a.confirmDelete).toHaveBeenCalledWith('a');
    expect(a.cancelDelete).toHaveBeenCalledTimes(1);

    const other = buildSidebarRows(input({ pendingDeleteId: 'x', actions: a }));
    expect(other.otherSideRows[0].isPendingDelete).toBe(true);
  });

  it('opens the title field on only the row being renamed and wires its save and cancel, in the shown list only', async () => {
    const a = actions();
    const { unifiedItems, otherSideRows } = buildSidebarRows(input({ renamingId: 'a', actions: a }));
    expect(unifiedItems.find(row => row.id === 'a')?.isRenaming).toBe(true);
    expect(unifiedItems.find(row => row.id === 'b')?.isRenaming).toBe(false);
    expect(otherSideRows[0].onRename).toBeUndefined();
    expect(otherSideRows[0].isRenaming).toBeUndefined();

    const row = unifiedItems.find(item => item.id === 'a')!;
    await expect(row.onRename?.('a', 'New name')).resolves.toBeNull();
    row.onCancelRename?.('a');
    expect(a.renameTask).toHaveBeenCalledWith('a', 'New name');
    expect(a.cancelRename).toHaveBeenCalledTimes(1);
  });

  it('starts a rename from the full title, not the shortened one a long live title shows', () => {
    const longTitle = 'Quarterly revenue reconciliation for the northern region including late invoices';
    const live = { ...createAgentState('live-1', 'Running now'), status: 'processing' as const, taskTitle: longTitle };
    const rows = buildSidebarRows(input({ allAgents: [live], activeIds: new Set(['live-1']) }));
    const row = rows.unifiedItems.find(item => item.id === 'live-1')!;
    expect(row.title.endsWith('...')).toBe(true);
    expect(row.renameValue).toBe(longTitle);
  });

  it('builds schedule rows in the scheduled view, confirming their delete through the scheduled handler, with no other-side rows', () => {
    const a = actions();
    const { unifiedItems, otherSideRows } = buildSidebarRows(input({ viewMode: 'scheduled', pendingDeleteId: 'schedule-1', actions: a }));
    expect(unifiedItems.map(row => row.id)).toEqual(['schedule-1']);
    expect(unifiedItems[0].isPendingDelete).toBe(true);
    unifiedItems[0].onConfirmDelete?.('schedule-1');
    expect(a.confirmDeleteScheduled).toHaveBeenCalledWith('schedule-1');
    expect(a.confirmDelete).not.toHaveBeenCalled();
    expect(otherSideRows).toEqual([]);
  });
});
