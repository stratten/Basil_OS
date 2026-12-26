import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import IconButton from '@shared/controls/IconButton';
import { isNavigableGraphTarget, navigateGraphEntity } from '@shared/graph/entityGraphApi';
import type { GraphNavigationAdapter } from '@shared/graph/types';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import { formatEntityType } from '../pensieveFormat';
import GraphEntityReplyPanel from '../GraphEntityReplyPanel';
import { isReplyableEntityType } from '../graphEntityReplyApi';
import type { ConstellationNode } from './constellationScene';
import { EntityTypeSwatch, OpenInWindowIcon } from './ConstellationHeaderParts';
import { ConnectIcon, FocusIcon, InspectIcon } from './ConstellationActionIcons';
import ConstellationNodeRemoval from './ConstellationNodeRemoval';
import ClearMessagesControl from './ClearMessagesControl';
import InspectorLatestResult from './InspectorLatestResult';
import NodeRespondControls from '../NodeRespondControls';
import { useEntityDetails } from '../useEntityDetails';
import type { NodeRemovedHandler } from './nodeRemoval';
import './constellation-actions.css';

const EDGE_MARGIN_PX = 8;

export interface ConstellationNodeActionMenuProps {
  node: ConstellationNode;
  /** Where the user right-clicked, in pixels from the top left of the map viewport. */
  anchor: { x: number; y: number };
  /** The size of the map viewport, so the menu is kept inside it. */
  viewportSize: { width: number; height: number };
  /** Only the map has a connect mode. Lists leave this and `onToggleConnect` out, and the Connect on map action is not shown. */
  isConnecting?: boolean;
  /** How the host opens an item's own record in a separate window. */
  navigation: GraphNavigationAdapter;
  onInspect: (node: ConstellationNode) => void;
  onFocusHere: (node: ConstellationNode) => void;
  onToggleConnect?: (node: ConstellationNode) => void;
  /** An item was archived or deleted from here. `message` says which, for the map's notice. */
  onRemoved: NodeRemovedHandler;
  onClose: () => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** The part of `element` that is actually on screen: the window, narrowed by every ancestor that clips or scrolls its overflow. */
function visibleClientBounds(element: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  const bounds = { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const style = window.getComputedStyle(ancestor);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const rect = ancestor.getBoundingClientRect();
    bounds.top = Math.max(bounds.top, rect.top);
    bounds.left = Math.max(bounds.left, rect.left);
    bounds.bottom = Math.min(bounds.bottom, rect.bottom);
    bounds.right = Math.min(bounds.right, rect.right);
  }
  return bounds;
}

/** The panel a right-click on an item opens: the actions the inspector offers, plus a follow-up box for items that can be replied to. */
export default function ConstellationNodeActionMenu({
  node,
  anchor,
  viewportSize,
  isConnecting = false,
  navigation,
  onInspect,
  onFocusHere,
  onToggleConnect,
  onRemoved,
  onClose,
}: ConstellationNodeActionMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState({
    left: anchor.x,
    top: anchor.y,
    maxHeight: Math.max(160, viewportSize.height - 2 * EDGE_MARGIN_PX),
  });
  const replyable = isReplyableEntityType(node.entityType);
  const [detailsRefresh, setDetailsRefresh] = useState(0);
  const { details } = useEntityDetails(node.id, detailsRefresh);
  const target = {
    entity_type: node.entityType,
    source_record_id: node.sourceRecordId,
    owner_session_id: node.ownerSessionId,
    canonical_key: node.canonicalKey,
    display_name: node.displayName,
    metadata: node.openUrl ? { open_url: node.openUrl } : undefined,
  };
  const canOpen = isNavigableGraphTarget(target, navigation);

  // The map can extend past the window's visible area, and the reply panel grows the menu after it opens, so placement is recomputed against the visible part of the map whenever either size changes.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const place = () => {
      const container = panel.offsetParent instanceof HTMLElement ? panel.offsetParent : null;
      const rect = container?.getBoundingClientRect();
      const containerWidth = rect && rect.width > 0 ? rect.width : viewportSize.width;
      const containerHeight = rect && rect.height > 0 ? rect.height : viewportSize.height;
      const clip = container ? visibleClientBounds(container) : null;
      const visibleTop = rect && clip ? Math.max(0, clip.top - rect.top) : 0;
      const visibleBottom = rect && clip ? Math.min(containerHeight, clip.bottom - rect.top) : containerHeight;
      const visibleLeft = rect && clip ? Math.max(0, clip.left - rect.left) : 0;
      const visibleRight = rect && clip ? Math.min(containerWidth, clip.right - rect.left) : containerWidth;
      const maxHeight = Math.max(120, visibleBottom - visibleTop - 2 * EDGE_MARGIN_PX);
      const chrome = panel.offsetHeight - panel.clientHeight;
      const height = Math.min(panel.scrollHeight + chrome, maxHeight);
      const width = panel.offsetWidth;
      const next = {
        left: clamp(anchor.x, visibleLeft + EDGE_MARGIN_PX, visibleRight - width - EDGE_MARGIN_PX),
        top: clamp(anchor.y, visibleTop + EDGE_MARGIN_PX, visibleBottom - height - EDGE_MARGIN_PX),
        maxHeight,
      };
      setPlacement((prev) =>
        prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight ? prev : next,
      );
    };
    place();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    observer?.observe(panel);
    for (const child of Array.from(panel.children)) observer?.observe(child);
    if (panel.offsetParent instanceof HTMLElement) observer?.observe(panel.offsetParent);
    window.addEventListener('resize', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [anchor.x, anchor.y, viewportSize.width, viewportSize.height, node.id]);

  useEffect(() => {
    // Escape does not close the menu: while dictating into the follow-up box it cancels the dictation, and it should not also throw the menu away. The close button and a click outside the menu dismiss it.
    const handlePointerDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [onClose]);

  const run = (action: (target: ConstellationNode) => void) => {
    action(node);
    onClose();
  };

  return (
    <div
      ref={panelRef}
      className="constellation-node-menu"
      role="dialog"
      aria-label={`Actions for ${node.displayName}`}
      style={{ left: placement.left, top: placement.top, maxHeight: placement.maxHeight }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <header className="constellation-node-menu__header">
        <span className="constellation-node-menu__type">
          <EntityTypeSwatch entityType={node.entityType} />
          {formatEntityType(node.entityType)}
        </span>
        <div className="constellation-node-menu__header-controls">
          <ConstellationNodeRemoval
            variant="header"
            node={node}
            onRemoved={(removed, message, undo) => {
              onRemoved(removed, message, undo);
              onClose();
            }}
          />
          {canOpen && (
            <button
              type="button"
              className="constellation-node-menu__open"
              title="Open in a separate window"
              aria-label={`Open ${node.displayName} in a separate window`}
              data-capability="open_window"
              onClick={() => {
                navigateGraphEntity(target, navigation);
                onClose();
              }}
            >
              <OpenInWindowIcon size={14} />
            </button>
          )}
          <WindowControlButton kind="close" label="Close" className="constellation-node-menu__close" onClick={onClose} />
        </div>
        <h3 className="constellation-node-menu__title">{node.displayName}</h3>
      </header>
      <NodeRespondControls node={node} details={details} onChanged={() => setDetailsRefresh((count) => count + 1)} />
      {replyable && (
        <section className="constellation-node-menu__reply" aria-label="Reply or follow up" data-capability="respond">
          <h4 className="constellation-node-menu__reply-title">Reply or follow up</h4>
          {details?.latest_result && (
            <InspectorLatestResult
              result={details.latest_result}
              onOpenTask={navigation.openTask && node.sourceRecordId ? () => navigation.openTask?.(node.sourceRecordId as string) : undefined}
            />
          )}
          <GraphEntityReplyPanel entityId={node.id} compact />
        </section>
      )}
      <div className="constellation-node-menu__actions" aria-label="Graph tools">
        <IconButton ariaLabel="Inspect" tooltip="Inspect: open this item in the inspector" onClick={() => run(onInspect)}>
          <InspectIcon />
        </IconButton>
        <IconButton ariaLabel="Focus here" tooltip="Focus here: show only this item and what it connects to" onClick={() => run(onFocusHere)}>
          <FocusIcon />
        </IconButton>
        {onToggleConnect && (
          <IconButton
            ariaLabel={isConnecting ? 'Cancel connect' : 'Connect on map'}
            tooltip={isConnecting ? 'Cancel connecting' : 'Connect on map: pick another item on the map to link to'}
            active={isConnecting}
            onClick={() => onToggleConnect && run(onToggleConnect)}
          >
            <ConnectIcon />
          </IconButton>
        )}
      </div>
      {node.entityType === 'conversation' && node.sourceRecordId && (
        <div className="constellation-node-menu__data" aria-label="Data" data-capability-group="data">
          <hr className="constellation-node-menu__divider" />
          <h4 className="constellation-node-menu__reply-title">Data</h4>
          <ClearMessagesControl entityId={node.id} onCleared={() => onClose()} />
        </div>
      )}
    </div>
  );
}
