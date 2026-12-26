import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import type { GraphViewNode } from '../pensieveApi';
import { OpenInWindowIcon } from '../constellation/ConstellationHeaderParts';
import { isFinishedWorkState } from '../constellation/constellationNodeModel';
import { isNavigableTarget } from '../pensieveNavigation';
import type { PensieveListActions } from './pensieveListContext';
import { usePensieveListActions } from './pensieveListContext';

/** Whether the item has a record of its own to open: a task, to-do, meeting, conversation or checklist item, or an external record with a web address. */
export function canOpenRecord(node: GraphViewNode): boolean {
  return isNavigableTarget(node) || Boolean(node.entity_type === 'external_record' && node.open_url);
}

/** The state classes a row wears: selected (inspector open), the item triage is on, the item whose menu is open, and finished (faded like a finished node). Starts with a space so it can be appended to a base class. */
export function rowStateClasses(actions: PensieveListActions | null, node: GraphViewNode): string {
  let classes = '';
  if (actions?.selectedId === node.id) classes += ' is-selected';
  if (actions?.triageId === node.id) classes += ' is-triage-current';
  if (actions?.menuId === node.id) classes += ' is-menu-open';
  if (isFinishedWorkState(node.work_state)) classes += ' is-finished';
  return classes;
}

/** The opacity a view highlight rule gave the item, when it dimmed it. */
export function rowRenderStyle(actions: PensieveListActions | null, node: GraphViewNode): CSSProperties | undefined {
  const style = actions?.renderStyleOf(node.id);
  return style && style.opacity < 1 ? { opacity: style.opacity } : undefined;
}

/** The right-click and keyboard handlers for a row: the context-menu key or Shift+F10 opens the same menu a right-click does, just inside the row. Empty when the row has no host. */
export function rowMenuHandlers(actions: PensieveListActions | null, node: GraphViewNode) {
  if (!actions) return {};
  return {
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      actions.openMenu(node, { clientX: event.clientX, clientY: event.clientY });
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget && !(event.target instanceof HTMLButtonElement)) return;
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      actions.openMenu(node, { clientX: rect.left + 24, clientY: rect.top + 24 });
    },
  };
}

function MoreIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="12.5" cy="8" r="1.4" />
    </svg>
  );
}

interface ItemRowToolsProps {
  node: GraphViewNode;
  /** Opens the item's own record in a separate window. */
  onOpen: (node: GraphViewNode) => void;
}

/** The two buttons at the end of a row: open the item's record in its own window, and the Actions menu a right-click also opens. */
export default function ItemRowTools({ node, onOpen }: ItemRowToolsProps) {
  const actions = usePensieveListActions();
  const canOpen = canOpenRecord(node);
  if (!canOpen && !actions) return null;
  return (
    <span className="pensieve-row-tools">
      {canOpen && (
        <button
          type="button"
          className="pensieve-row-btn"
          aria-label={`Open ${node.display_name} in a separate window`}
          title="Open in a separate window"
          onClick={() => onOpen(node)}
        >
          <OpenInWindowIcon size={13} />
        </button>
      )}
      {actions && (
        <button
          type="button"
          className="pensieve-row-btn"
          aria-label={`Actions for ${node.display_name}`}
          aria-haspopup="dialog"
          aria-expanded={actions.menuId === node.id}
          title="Actions: inspect, link, follow up, focus, archive, delete, or remove from Pensieve"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            actions.openMenu(node, { clientX: rect.left, clientY: rect.bottom });
          }}
        >
          <MoreIcon />
        </button>
      )}
    </span>
  );
}
