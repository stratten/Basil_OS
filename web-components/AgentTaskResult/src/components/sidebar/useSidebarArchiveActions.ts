import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import * as api from '../../services/api';
import { agentStore } from '../../store/agentStore';
import type { AgentState, AgentTaskListItem } from '../../types';
import type { SidebarContextMenuState } from './SidebarContextMenu';
import type { SidebarViewMode } from './SidebarHeader';
import { isActiveStatus } from './sidebarItemBuilders';
import { useAgentTasksChanged, type AgentTasksChange } from './useAgentTasksChanged';

interface Args {
  allAgents: AgentState[];
  viewMode: SidebarViewMode;
  searchQuery: string;
  setHistory: Dispatch<SetStateAction<AgentTaskListItem[]>>;
  setLoadedHistory: Dispatch<SetStateAction<AgentTaskListItem[]>>;
  setContextMenu: (menu: SidebarContextMenuState | null) => void;
  setPendingDeleteId: (id: string | null) => void;
  /** Drops rows from the other list's search matches. */
  removeOtherSideIds: (ids: ReadonlySet<string>) => void;
  /** Reloads the shown list from the backend. */
  loadHistory: () => Promise<void>;
  /** Runs the current search again, so a chain that moved between lists appears among the shown rows. */
  rerunSearch: (trimmedQuery: string) => void;
  onAgentTaskDeleted?: (agentTaskId: string) => void;
}

/**
 * Archiving, unarchiving, and deleting chains from the task list, and keeping the list right when something else does it.
 * `sessionArchivedRootIds` are the chains archived since the sidebar opened: Tasks merges live store agents in unconditionally, so these are filtered out of it until the chain becomes active again, which returns it to Tasks the moment an agent of it starts working (a follow-up submitted from an open detail view, for example).
 */
export function useSidebarArchiveActions({
  allAgents,
  viewMode,
  searchQuery,
  setHistory,
  setLoadedHistory,
  setContextMenu,
  setPendingDeleteId,
  removeOtherSideIds,
  loadHistory,
  rerunSearch,
  onAgentTaskDeleted,
}: Args) {
  const [sessionArchivedRootIds, setSessionArchivedRootIds] = useState<Set<string>>(() => new Set());
  const isArchivedView = viewMode === 'archived';

  const confirmDelete = useCallback(async (id: string) => {
    try {
      await api.deleteAgentTask(id);
      setHistory(prev => prev.filter(h => h.id !== id));
      removeOtherSideIds(new Set([id]));
      agentStore.removeAgent(id);
      onAgentTaskDeleted?.(id);
    } catch (err) {
      console.error('[Sidebar] Delete failed:', err);
    } finally {
      setPendingDeleteId(null);
    }
  }, [onAgentTaskDeleted, removeOtherSideIds, setHistory, setPendingDeleteId]);

  // Something other than this sidebar, such as an agent clearing out old tasks, archived, restored or deleted whole chains. The named rows leave the list at once, which fades them out, and the list is then reloaded so it matches what is stored.
  useAgentTasksChanged((change: AgentTasksChange) => {
    const named = new Set([...change.taskIds, ...change.rootTaskIds]);
    const withoutNamed = (items: AgentTaskListItem[]) => items.filter(item => !named.has(item.id));
    setHistory(withoutNamed);
    setLoadedHistory(withoutNamed);
    removeOtherSideIds(named);
    if (change.action === 'delete') {
      named.forEach(id => {
        agentStore.removeAgent(id);
        onAgentTaskDeleted?.(id);
      });
    } else {
      setSessionArchivedRootIds(prev => {
        const next = new Set(prev);
        change.rootTaskIds.forEach(rootId => (change.action === 'archive' ? next.add(rootId) : next.delete(rootId)));
        return next;
      });
    }
    if (viewMode !== 'scheduled') void loadHistory();
  });

  const archiveChain = useCallback(async (id: string) => {
    const rootId = agentStore.getAgent(id)?.rootTaskId || id;
    try {
      await api.archiveAgentTask(id);
      setHistory(prev => prev.filter(h => h.id !== id && h.id !== rootId));
      setLoadedHistory(prev => prev.filter(h => h.id !== id && h.id !== rootId));
      setSessionArchivedRootIds(prev => new Set(prev).add(rootId));
      setContextMenu(null);
    } catch (err) {
      console.error('[Sidebar] Archive failed:', err);
    }
  }, [setContextMenu, setHistory, setLoadedHistory]);

  const unarchiveChain = useCallback(async (id: string) => {
    try {
      await api.unarchiveAgentTask(id);
      setHistory(prev => prev.filter(h => h.id !== id));
      setLoadedHistory(prev => prev.filter(h => h.id !== id));
      setSessionArchivedRootIds(prev => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setContextMenu(null);
    } catch (err) {
      console.error('[Sidebar] Unarchive failed:', err);
    }
  }, [setContextMenu, setHistory, setLoadedHistory]);

  // The archive action of a row from the other list's matches moves it to the shown list: from Tasks an archived match is restored, and from Archived a task match is archived. The search then runs again so the moved chain appears among the shown rows.
  const moveOtherSideRow = async (id: string) => {
    const rootId = agentStore.getAgent(id)?.rootTaskId || id;
    const archiving = isArchivedView;
    try {
      if (archiving) await api.archiveAgentTask(id);
      else await api.unarchiveAgentTask(id);
      removeOtherSideIds(new Set([id, rootId]));
      setSessionArchivedRootIds(prev => {
        const next = new Set(prev);
        if (archiving) next.add(rootId);
        else next.delete(rootId);
        return next;
      });
      setContextMenu(null);
      const trimmed = searchQuery.trim();
      if (trimmed) rerunSearch(trimmed);
    } catch (err) {
      console.error('[Sidebar] Moving a search match failed:', err);
    }
  };

  // A chain archived this session returns to Tasks the moment its agent becomes active again.
  useEffect(() => {
    if (sessionArchivedRootIds.size === 0) return;
    const reactivated = allAgents.filter(agent =>
      isActiveStatus(agent.status) && sessionArchivedRootIds.has(agent.rootTaskId || agent.agentTaskId));
    if (reactivated.length === 0) return;
    setSessionArchivedRootIds(prev => {
      const next = new Set(prev);
      reactivated.forEach(agent => next.delete(agent.rootTaskId || agent.agentTaskId));
      return next;
    });
  }, [allAgents, sessionArchivedRootIds]);

  return { sessionArchivedRootIds, confirmDelete, archiveChain, unarchiveChain, moveOtherSideRow };
}
