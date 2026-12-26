import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import CollapsibleSidebar from '@shared/disclosure/CollapsibleSidebar';
import '@shared/disclosure/collapsible-sidebar.css';
import { LIST_ITEM_KEY_ATTRIBUTE } from '@shared/motion/useListReorderAnimation';
import type { GraphNavigationAdapter } from '@shared/graph/types';
import type { GraphViewNode, GraphViewResult } from '../pensieveApi';
import ConstellationInspector from '../constellation/ConstellationInspector';
import { useMarkViewedWhileSelected } from '../useMarkViewedWhileSelected';
import ConstellationLegend from '../constellation/ConstellationLegend';
import ConstellationNodeActionMenu from '../constellation/ConstellationNodeActionMenu';
import ConstellationTriagePanel, { type ConstellationTriageItem } from '../constellation/ConstellationTriagePanel';
import { resolveHubEntityTypes } from '../constellation/constellationNodeModel';
import { evaluateRenderRules } from '../constellation/constellationRenderRules';
import type { ConstellationNode } from '../constellation/constellationTypes';
import type { FocusedEntityFilter } from '../toolbar/PensieveFilterBar';
import '../constellation/ConstellationView.css';
import { listEdgesOf, listItemsById, neighborhoodOf } from './listItems';
import PensieveNeedsYouBar from './PensieveNeedsYouBar';
import { PensieveListContext, type ListMenuPoint, type PensieveListActions } from './pensieveListContext';
import { useDraftSending } from './useDraftSending';
import { useTriageSession } from './useTriageSession';
import './pensieve-list-parity.css';

export interface PensieveListHostProps {
  /** False for the map, which has its own host. The children are then rendered untouched. */
  enabled: boolean;
  children: ReactNode;
  result: GraphViewResult | null;
  /** The items the list is showing, after every filter. Triage and the key look at exactly these. */
  nodes: readonly GraphViewNode[];
  navigation: GraphNavigationAdapter;
  /** Changes when the user switches view or layout; selection, the menu and triage are dropped. */
  resetKey: string;
  /** Sets the "Linked to" filter, the list's version of the map's Focus here. */
  onFocusEntity: (focus: FocusedEntityFilter) => void;
  /** Reload the view after an item changed (link added, attribute edited, item removed). */
  onGraphChanged: () => void;
}

interface MenuState {
  nodeId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export default function PensieveListHost({ enabled, children, ...rest }: PensieveListHostProps) {
  if (!enabled) return <>{children}</>;
  return <ActiveListHost {...rest}>{children}</ActiveListHost>;
}

function ActiveListHost({ children, result, nodes, navigation, resetKey, onFocusEntity, onGraphChanged }: Omit<PensieveListHostProps, 'enabled'>) {
  const hubEntityTypes = useMemo(() => resolveHubEntityTypes(result), [result]);
  const rawById = useMemo(() => new Map(nodes.map((node) => [node.id, node] as const)), [nodes]);

  // Every returned item in the inspector's shape, and what the view's highlight rules say about each. The rules write onto the items they are given, so they run on the freshly built ones.
  const { items, legendItems } = useMemo(() => {
    const built = listItemsById(nodes, hubEntityTypes);
    const dynamic = evaluateRenderRules([...built.values()], listEdgesOf(nodes), null, result?.spec.render_rules);
    return { items: built, legendItems: dynamic };
  }, [nodes, hubEntityTypes, result]);
  const legendNodes = useMemo(() => nodes.map((node) => ({ entityType: node.entity_type })), [nodes]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // An item the user picked from the inspector's neighbor list that this view did not return.
  const [outsideItem, setOutsideItem] = useState<ConstellationNode | null>(null);
  const [retainedItem, setRetainedItem] = useState<ConstellationNode | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeUndo, setNoticeUndo] = useState<{ run: () => Promise<void> } | null>(null);

  const selected = selectedId ? (items.get(selectedId) ?? (outsideItem?.id === selectedId ? outsideItem : null)) : null;
  // Keep the last inspected item while the sidebar slides closed so its content fades instead of snapping empty.
  useEffect(() => {
    if (selected) setRetainedItem(selected);
  }, [selected]);
  const inspectorItem = selected ?? retainedItem;
  useMarkViewedWhileSelected(selected, onGraphChanged);

  const neighborhood = useMemo(() => {
    if (!inspectorItem) return null;
    const raw = rawById.get(inspectorItem.id);
    if (!raw) return { edges: [], nodeById: new Map([[inspectorItem.id, inspectorItem]]) };
    return neighborhoodOf(raw, inspectorItem, items, hubEntityTypes);
  }, [inspectorItem, rawById, items, hubEntityTypes]);

  const selectItem = useCallback(
    (item: ConstellationNode) => {
      setMenu(null);
      setSelectedId(item.id);
      setOutsideItem(items.has(item.id) ? null : item);
    },
    [items],
  );
  const selectNode = useCallback(
    (node: GraphViewNode) => {
      const item = items.get(node.id);
      if (item) selectItem(item);
    },
    [items, selectItem],
  );

  const openMenu = useCallback((node: GraphViewNode, point: ListMenuPoint) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMenu({ nodeId: node.id, x: point.clientX - rect.left, y: point.clientY - rect.top, width: rect.width, height: rect.height });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const menuItem = menu ? (items.get(menu.nodeId) ?? null) : null;

  const focusHere = useCallback(
    (item: ConstellationNode) => {
      setMenu(null);
      onFocusEntity({ id: item.id, displayName: item.displayName, entityType: item.entityType });
    },
    [onFocusEntity],
  );

  const handleRemoved = useCallback(
    (removed: ConstellationNode, message: string, undo?: () => Promise<void>) => {
      setNotice(message);
      setNoticeUndo(undo ? { run: undo } : null);
      setMenu(null);
      setSelectedId((current) => (current === removed.id ? null : current));
      onGraphChanged();
    },
    [onGraphChanged],
  );

  // Triage walks the items one at a time in the docked panel, so the inspector steps aside and the row being worked on is marked and scrolled into view.
  const focusTriageItem = useCallback((item: ConstellationTriageItem) => {
    setSelectedId(null);
    setMenu(null);
    const rows = stageRef.current?.querySelectorAll<HTMLElement>(`[${LIST_ITEM_KEY_ATTRIBUTE}]`) ?? [];
    const row = Array.from(rows).find((candidate) => candidate.getAttribute(LIST_ITEM_KEY_ATTRIBUTE) === item.id);
    row?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const { triage, counts, start: startTriage, step: stepTriage, end: endTriage } = useTriageSession(nodes, focusTriageItem);
  const triageId = triage ? (triage.items[triage.index]?.id ?? null) : null;

  const drafts = useDraftSending(nodes, (entityId) => {
    const item = items.get(entityId);
    if (!item) return;
    endTriage();
    selectItem(item);
  });

  // Switching view or layout drops everything that belonged to the old list.
  useEffect(() => {
    setSelectedId(null);
    setOutsideItem(null);
    setRetainedItem(null);
    setMenu(null);
    endTriage();
  }, [resetKey, endTriage]);

  const actions = useMemo<PensieveListActions>(
    () => ({
      selectedId,
      menuId: menu?.nodeId ?? null,
      triageId,
      select: selectNode,
      openMenu,
      renderStyleOf: (nodeId) => items.get(nodeId)?.renderStyle,
    }),
    [selectedId, menu?.nodeId, triageId, selectNode, openMenu, items],
  );

  return (
    <PensieveListContext.Provider value={actions}>
      <div className="pensieve-list-host">
        <div className="pensieve-list-chrome">
          <PensieveNeedsYouBar
            decisionCount={counts.decisions}
            waitingCount={counts.all}
            triageActive={triage !== null}
            onStartTriage={startTriage}
            onEndTriage={endTriage}
            draftCount={drafts.draftIds.length}
            sendingDrafts={drafts.sending}
            onSendDrafts={drafts.requestSend}
            draftMessage={drafts.message}
            onDismissDraftMessage={drafts.dismiss}
          />
          {notice && (
            <div className="constellation-banner constellation-banner--compact" role="status">
              <span className="constellation-banner__main">{notice}</span>
              {noticeUndo && (
                <button
                  type="button"
                  className="shared-graph-btn"
                  onClick={() => {
                    const undo = noticeUndo;
                    setNoticeUndo(null);
                    setNotice(null);
                    void undo.run().then(onGraphChanged).catch((err: unknown) => setNotice(err instanceof Error ? err.message : 'Could not undo that.'));
                  }}
                >
                  Undo
                </button>
              )}
              <button type="button" className="shared-graph-btn" onClick={() => { setNotice(null); setNoticeUndo(null); }}>
                Dismiss
              </button>
            </div>
          )}
          {nodes.length > 0 && <ConstellationLegend docked nodes={legendNodes} dynamicItems={legendItems} />}
        </div>

        <div ref={stageRef} className="constellation-stage pensieve-list-stage">
          <CollapsibleSidebar
            expanded={Boolean(selected)}
            side="start"
            className="constellation-inspector-sidebar"
            ariaLabel={inspectorItem ? `Inspector for ${inspectorItem.displayName}` : 'Item inspector'}
            resizable={{
              defaultWidth: 326,
              minWidth: 240,
              maxWidth: 520,
              storageKey: 'basil.sidebar.pensieve-list-inspector.width',
              ariaLabel: 'Resize item inspector',
            }}
            collapsedContent={null}
          >
            <ConstellationInspector
              node={inspectorItem}
              connectedEdges={neighborhood?.edges ?? []}
              nodeById={neighborhood?.nodeById ?? new Map()}
              linksLabel="Linked items"
              navigation={navigation}
              onClose={() => setSelectedId(null)}
              onFocusHere={focusHere}
              onSelectNeighbor={selectItem}
              onGraphChanged={onGraphChanged}
              onRemoved={handleRemoved}
            />
          </CollapsibleSidebar>

          <div className="pensieve-list-stage__body">{children}</div>

          {menu && menuItem && (
            <ConstellationNodeActionMenu
              node={menuItem}
              anchor={{ x: menu.x, y: menu.y }}
              viewportSize={{ width: menu.width, height: menu.height }}
              navigation={navigation}
              onInspect={selectItem}
              onFocusHere={focusHere}
              onRemoved={handleRemoved}
              onClose={closeMenu}
            />
          )}
        </div>

        {triage && (
          <ConstellationTriagePanel
            variant="dock"
            items={triage.items}
            scope={triage.scope}
            index={triage.index}
            onPrevious={() => stepTriage(-1)}
            onNext={() => stepTriage(1)}
            onEnd={endTriage}
            draftCount={drafts.draftIds.length}
            sendingDrafts={drafts.sending}
            onSendDrafts={drafts.requestSend}
          />
        )}
        {drafts.dialog}
      </div>
    </PensieveListContext.Provider>
  );
}
