import type { MouseEvent } from 'react';
import type { AgentState, AgentTaskListItem, ScheduledAgentTask } from '../../types';
import { agentStore } from '../../store/agentStore';
import { startScheduledRunNow } from '../../services/scheduledRunNow';
import type { AgentTaskRowProps } from './AgentTaskRow';
import { liveAgentMatchesFilters, type SidebarFilters } from './sidebarFilters';
import { buildHistoryItems, buildScheduledItems } from './sidebarItemBuilders';
import type { SidebarViewMode } from './SidebarHeader';

/** What a row can do, supplied by the sidebar that owns the lists. */
export interface SidebarRowActions {
  selectAgent: (agentTaskId: string) => void;
  selectHistoryId: (id: string) => void;
  requestDelete: (id: string) => void;
  confirmDelete: (id: string) => void;
  confirmDeleteScheduled: (scheduledAgentTaskId: string) => void;
  cancelDelete: () => void;
  archiveChain: (id: string) => void;
  unarchiveChain: (id: string) => void;
  /** Moves a row from the other list's matches into the shown list. */
  moveOtherSideRow: (id: string) => void;
  detachAgentTask: (id: string) => void;
  cancelAgentTask: (agentTaskId: string) => void;
  openContextMenuForId: (event: MouseEvent, id: string) => void;
  openOtherSideContextMenu: (event: MouseEvent, id: string) => void;
  viewScheduledAgentTask: (scheduledAgentTaskId: string) => void;
  toggleScheduled: (scheduledAgentTaskId: string, nextActive: boolean) => void;
  /** Saves a title the person typed for a task. Resolves with null once it is saved, or with the reason it was not. */
  renameTask: (id: string, title: string) => Promise<string | null>;
  cancelRename: () => void;
}

export interface SidebarRowsInput {
  viewMode: SidebarViewMode;
  /** A search query is in the box. */
  isSearchActive: boolean;
  filters: SidebarFilters;
  filtersActive: boolean;
  filteredBackendIds: ReadonlySet<string>;
  /** Live agents from the store, merged into the Tasks list. */
  allAgents: AgentState[];
  /** Root ids archived this session, kept out of Tasks until the chain becomes active again. */
  sessionArchivedRootIds: ReadonlySet<string>;
  history: AgentTaskListItem[];
  otherSideItems: AgentTaskListItem[];
  scheduled: ScheduledAgentTask[];
  activeIds: Set<string>;
  detachedRootsElsewhere?: Set<string>;
  selectedId?: string | null;
  viewedAgentTaskId?: string | null;
  viewedRootId?: string | null;
  selectedScheduledAgentTaskId?: string | null;
  openingId: string | null;
  pendingDeleteId: string | null;
  /** The task whose title is being edited in place, if any. */
  renamingId: string | null;
  pendingFollowUps: Readonly<Record<string, string>>;
  actions: SidebarRowActions;
}

/** Gives every row the inline delete confirmation: the one row whose id is pending shows it, and its buttons confirm or cancel. */
function withDeleteConfirmation(
  items: AgentTaskRowProps[],
  pendingDeleteId: string | null,
  confirm: (id: string) => void,
  cancel: () => void,
): AgentTaskRowProps[] {
  return items.map(item => ({
    ...item,
    isPendingDelete: item.id === pendingDeleteId,
    onConfirmDelete: confirm,
    onCancelDeleteRequest: cancel,
  }));
}

/** Lets the one row whose id is being renamed show its title field, and gives every row the actions that save or cancel it. */
function withRename(
  items: AgentTaskRowProps[],
  renamingId: string | null,
  rename: (id: string, title: string) => Promise<string | null>,
  cancel: () => void,
): AgentTaskRowProps[] {
  return items.map(item => ({
    ...item,
    isRenaming: item.id === renamingId,
    onRename: rename,
    onCancelRename: cancel,
  }));
}

/**
 * The rows of the open task list, built from the lists the sidebar holds.
 * `unifiedItems` is the shown list: live and finished tasks for Tasks and Archived (the Archived view never merges in live store agents), or the schedules for Scheduled. `otherSideRows` are the other list's search matches, built like the shown rows except that their archive action and label are the opposite and that no live task is merged in.
 */
export function buildSidebarRows(input: SidebarRowsInput): { unifiedItems: AgentTaskRowProps[]; otherSideRows: AgentTaskRowProps[] } {
  const { actions, pendingDeleteId } = input;
  const isArchivedView = input.viewMode === 'archived';
  const detachedRoots = input.detachedRootsElsewhere ?? new Set<string>();
  const getAgentRootTaskId = (agentTaskId: string) => agentStore.getAgent(agentTaskId)?.rootTaskId;

  if (input.viewMode === 'scheduled') {
    const scheduledItems = buildScheduledItems({
      scheduled: input.scheduled,
      selectedScheduledAgentTaskId: input.selectedScheduledAgentTaskId,
      onViewScheduledAgentTask: actions.viewScheduledAgentTask,
      deleteScheduledAgentTask: actions.requestDelete,
      toggleScheduledAgentTask: actions.toggleScheduled,
      runScheduledAgentTask: startScheduledRunNow,
    });
    return {
      unifiedItems: withDeleteConfirmation(scheduledItems, pendingDeleteId, actions.confirmDeleteScheduled, actions.cancelDelete),
      otherSideRows: [],
    };
  }

  const visibleAgents = isArchivedView
    ? []
    : input.allAgents.filter(agent =>
      !input.sessionArchivedRootIds.has(agent.rootTaskId || agent.agentTaskId)
      && liveAgentMatchesFilters(agent, input.filters, input.filteredBackendIds));

  const shared = {
    detachedRoots,
    selectedId: input.selectedId,
    viewedAgentTaskId: input.viewedAgentTaskId,
    viewedRootId: input.viewedRootId,
    openingId: input.openingId,
    selectAgent: actions.selectAgent,
    handleSelectHistoryId: actions.selectHistoryId,
    requestDeleteId: actions.requestDelete,
    detachAgentTask: actions.detachAgentTask,
    cancelAgentTask: actions.cancelAgentTask,
    getAgentRootTaskId,
    pendingFollowUps: input.pendingFollowUps,
  };

  const historyItems = buildHistoryItems({
    ...shared,
    allAgents: visibleAgents,
    history: input.history,
    activeIds: isArchivedView ? new Set<string>() : input.activeIds,
    archiveAgentTask: isArchivedView ? actions.unarchiveChain : actions.archiveChain,
    archiveLabel: isArchivedView ? 'Unarchive' : 'Archive',
    openContextMenuForId: actions.openContextMenuForId,
    preserveHistoryOrder: input.isSearchActive || input.filtersActive,
  });

  const otherSideRows = buildHistoryItems({
    ...shared,
    allAgents: [],
    history: input.otherSideItems,
    activeIds: new Set<string>(),
    archiveAgentTask: actions.moveOtherSideRow,
    archiveLabel: isArchivedView ? 'Archive' : 'Unarchive',
    openContextMenuForId: actions.openOtherSideContextMenu,
    preserveHistoryOrder: true,
  });

  return {
    unifiedItems: withRename(
      withDeleteConfirmation(historyItems, pendingDeleteId, actions.confirmDelete, actions.cancelDelete),
      input.renamingId,
      actions.renameTask,
      actions.cancelRename,
    ),
    otherSideRows: withDeleteConfirmation(otherSideRows, pendingDeleteId, actions.confirmDelete, actions.cancelDelete),
  };
}
