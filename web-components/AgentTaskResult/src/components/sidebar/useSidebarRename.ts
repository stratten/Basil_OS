import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import * as api from '../../services/api';
import { agentStore } from '../../store/agentStore';
import { notifyTaskRenamed, useTaskRenamed } from '../../store/taskRename';
import type { AgentTaskListItem } from '../../types';
import type { SidebarContextMenuState } from './SidebarContextMenu';

interface Args {
  setHistory: Dispatch<SetStateAction<AgentTaskListItem[]>>;
  setLoadedHistory: Dispatch<SetStateAction<AgentTaskListItem[]>>;
  setContextMenu: (menu: SidebarContextMenuState | null) => void;
}

export const RENAME_FAILED_MESSAGE = 'Could not rename this task. Try again.';

/**
 * Renaming a task from its row: which row is being edited, saving the typed title, and keeping every list that shows the title right.
 * A rename arrives from this window's own save and from the `agent_task_title` event another window's rename sends, and both reach the loaded lists the same way, so a task renamed elsewhere changes here without a reload.
 */
export function useSidebarRename({ setHistory, setLoadedHistory, setContextMenu }: Args) {
  const [renamingId, setRenamingId] = useState<string | null>(null);

  const startRename = useCallback((id: string) => {
    setContextMenu(null);
    setRenamingId(id);
  }, [setContextMenu]);

  const cancelRename = useCallback(() => setRenamingId(null), []);

  // Resolves with null once the title is saved, or with a message for the field to show. The field stays open on a failure so the typed title is not lost.
  const submitRename = useCallback(async (id: string, title: string): Promise<string | null> => {
    try {
      const saved = await api.renameAgentTask(id, title);
      const rootId = agentStore.getAgent(id)?.rootTaskId || id;
      const savedTitle = saved.title || title;
      agentStore.renameAgentTask(rootId, savedTitle);
      notifyTaskRenamed({ rootTaskId: rootId, title: savedTitle });
      if (rootId !== id) notifyTaskRenamed({ rootTaskId: id, title: savedTitle });
      setRenamingId(null);
      return null;
    } catch (err) {
      console.error('[Sidebar] Rename failed:', err);
      return RENAME_FAILED_MESSAGE;
    }
  }, []);

  useTaskRenamed(({ rootTaskId, title }) => {
    const withTitle = (items: AgentTaskListItem[]) =>
      items.some(item => item.id === rootTaskId && item.title !== title)
        ? items.map(item => (item.id === rootTaskId ? { ...item, title } : item))
        : items;
    setHistory(withTitle);
    setLoadedHistory(withTitle);
  });

  return { renamingId, startRename, cancelRename, submitRename };
}
