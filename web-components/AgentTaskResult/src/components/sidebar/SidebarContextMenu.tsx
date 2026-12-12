import { useEffect } from 'react';
import { openDetachedAgentTask } from '../../services/bridge';
import type { AgentTaskListItem } from '../../types';
import { ArchiveBoxIcon, OpenInSeparateWindowIcon, RenameIcon, TrashIcon } from './SidebarIcons';

/** The row a context menu was opened on, and where it was opened. */
export interface SidebarContextMenuState {
  x: number;
  y: number;
  item: AgentTaskListItem;
  rootTaskId?: string;
  canDelete?: boolean;
  canArchive?: boolean;
  /** True for a row from the other list's search matches, whose archive action is the opposite of the shown list's. */
  otherSide?: boolean;
}

/**
 * The right-click menu of a task row: open it in its own window, rename it, archive or unarchive it, and delete it. Rename is offered for the shown list's rows only, because a match from the other list has no row here to edit. The archive label follows the list the row belongs to, so a match from the other list offers the opposite of the shown list's action.
 * It closes on any click outside it, and when an action is chosen.
 */
export function SidebarContextMenu({
  menu,
  isArchivedView,
  onClose,
  onRename,
  onArchive,
  onDelete,
}: {
  menu: SidebarContextMenuState;
  isArchivedView: boolean;
  onClose: () => void;
  /** Starts editing the title of the row the menu was opened on. */
  onRename: (id: string) => void;
  /** Moves the chain between Tasks and Archived. `otherSide` says the row came from the other list's matches. */
  onArchive: (targetId: string, otherSide: boolean) => void;
  onDelete: (id: string) => void;
}) {
  useEffect(() => {
    window.addEventListener('click', onClose);
    return () => window.removeEventListener('click', onClose);
  }, [onClose]);

  return (
    <div
      className="context-menu"
      style={{ position: 'fixed', left: menu.x, top: menu.y, zIndex: 100 }}
      onClick={e => e.stopPropagation()}
    >
      <button
        className="context-menu-item"
        onClick={() => {
          openDetachedAgentTask(menu.rootTaskId ?? menu.item.id);
          onClose();
        }}
      >
        <OpenInSeparateWindowIcon size={10} />
        <span>Open in separate window</span>
      </button>
      {!menu.otherSide && (
        <button
          className="context-menu-item"
          onClick={() => onRename(menu.item.id)}
        >
          <RenameIcon size={10} />
          <span>Rename</span>
        </button>
      )}
      {menu.canArchive !== false && (
        <button
          className="context-menu-item"
          onClick={() => onArchive(menu.rootTaskId ?? menu.item.id, Boolean(menu.otherSide))}
        >
          <ArchiveBoxIcon size={10} />
          <span>{isArchivedView !== Boolean(menu.otherSide) ? 'Unarchive' : 'Archive'}</span>
        </button>
      )}
      {menu.canDelete !== false && (
        <button
          className="context-menu-item danger"
          onClick={() => onDelete(menu.item.id)}
        >
          <TrashIcon size={10} />
          <span>Delete</span>
        </button>
      )}
    </div>
  );
}
