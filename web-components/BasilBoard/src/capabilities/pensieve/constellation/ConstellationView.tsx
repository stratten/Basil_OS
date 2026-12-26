import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import CollapsibleSidebar from '@shared/disclosure/CollapsibleSidebar';
import '@shared/disclosure/collapsible-sidebar.css';
import TokenizedSelect from '@shared/inputs/TokenizedSelect';
import { createGraphEdge } from '@shared/graph/entityGraphApi';
import type { GraphNavigationAdapter } from '@shared/graph/types';
import type { GraphViewResult } from '../pensieveApi';
import {
  buildConstellationScene,
  type ConstellationMode,
  type ConstellationNode,
} from './constellationScene';
import ConstellationInspector from './ConstellationInspector';
import { useMarkViewedWhileSelected } from '../useMarkViewedWhileSelected';
import { ConstellationDetailControls, ConstellationLinksToggle, type ConstellationDetailControl } from './ConstellationCanvasControls';
import ConstellationGravityControl from './ConstellationGravityControl';
import { clampGravity, loadGravity, saveGravity } from './constellationGravity';
import ConstellationMapControls from './ConstellationMapControls';
import ConstellationNodeActionMenu from './ConstellationNodeActionMenu';
import type { NodeRemovedHandler } from './nodeRemoval';
import ConstellationTriagePanel, { type ConstellationTriageItem } from './ConstellationTriagePanel';
import { mergeLayoutMemory, type ForceLayoutMemory } from './constellationForceLayout';
import { buildTriageList, triageCounts, type TriageScope } from './constellationTriage';
import ReplyDraftsReviewDialog, { type ReplyDraftLabel } from '../ReplyDraftsReviewDialog';
import { useReplyDraftIds } from '../replyDrafts';
import { useSendReplyDrafts } from '../sendReplyDrafts';
import type { ConstellationContextPoint } from './constellationTypes';
import ConstellationSvgCanvas from './ConstellationSvgCanvas';
import './ConstellationView.css';

const LazyConstellation3dCanvas = lazy(() => import('./Constellation3dCanvas'));

export interface ConstellationViewProps {
  result: GraphViewResult;
  navigation: GraphNavigationAdapter;
  onGraphChanged: () => void;
  /** The view's own focus (a saved or steered view's `focus_entity_id`). A change navigates into that solar system. Defaults to `result.spec.focus_entity_id`; pass it when `result` may come from a query scoped to the user's current focus, so that result arriving is never mistaken for a navigation. */
  viewFocusId?: string | null;
  /** Reports the solar system the user is looking at, or null in the cluster overview. */
  onFocusChange?: (focalId: string | null) => void;
  /** Changes when the data behind the layout changes source (for example, a focused query arriving), so existing orbs glide once to their new places. */
  layoutEpoch?: string;
  /** How much the map draws, and how to change it. Without it the map has no show less or show more controls. */
  detail?: ConstellationDetailControl;
}

const CONNECT_EDGE_TYPES = [
  { value: 'relates_to', label: 'Related to' },
  { value: 'belongs_to', label: 'Belongs to' },
  { value: 'blocks', label: 'Blocks' },
  { value: 'depends_on', label: 'Depends on' },
  { value: 'about', label: 'About' },
] as const;

interface ConstellationNavEntry {
  layoutMode: ConstellationMode;
  focalNodeId: string | null;
  selectedNodeId: string | null;
  label?: string;
}

const MAX_NAV_HISTORY = 50;

function isSameNavEntry(a: ConstellationNavEntry, b: ConstellationNavEntry): boolean {
  return (
    a.layoutMode === b.layoutMode
    && a.focalNodeId === b.focalNodeId
    && a.selectedNodeId === b.selectedNodeId
  );
}

export default function ConstellationView({
  result,
  navigation,
  onGraphChanged,
  viewFocusId: viewFocusIdProp,
  onFocusChange,
  layoutEpoch = '',
  detail,
}: ConstellationViewProps) {
  const viewFocusId = viewFocusIdProp === undefined ? (result.spec.focus_entity_id ?? null) : viewFocusIdProp;
  const initialLayoutMode: ConstellationMode = viewFocusId ? 'solar_system' : 'clusters';
  const initialFocalId: string | null = viewFocusId;

  const [rendererMode, setRendererMode] = useState<'2d' | '3d'>('2d');
  const [layoutMode, setLayoutMode] = useState<ConstellationMode>(initialLayoutMode);
  const [focalNodeId, setFocalNodeId] = useState<string | null>(initialFocalId);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [navState, setNavState] = useState<{ entries: ConstellationNavEntry[]; index: number }>(() => ({
    entries: [{ layoutMode: initialLayoutMode, focalNodeId: initialFocalId, selectedNodeId: null }],
    index: 0,
  }));
  const prevSpecFocusIdRef = useRef<string | null>(initialFocalId);

  const navigateTo = (next: ConstellationNavEntry) => {
    setLayoutMode(next.layoutMode);
    setFocalNodeId(next.focalNodeId);
    setSelectedNodeId(next.selectedNodeId);
    setNavState((prev) => {
      const current = prev.entries[prev.index];
      if (current && isSameNavEntry(current, next)) return prev;
      const truncated = prev.entries.slice(0, prev.index + 1);
      const appended = [...truncated, next];
      const trimmed = appended.length > MAX_NAV_HISTORY
        ? appended.slice(appended.length - MAX_NAV_HISTORY)
        : appended;
      return { entries: trimmed, index: trimmed.length - 1 };
    });
  };

  const canGoBack = navState.index > 0;
  const canGoForward = navState.index < navState.entries.length - 1;
  const prevNavEntry = canGoBack ? navState.entries[navState.index - 1] : null;
  const nextNavEntry = canGoForward ? navState.entries[navState.index + 1] : null;

  const handleGoBack = () => {
    if (!canGoBack) return;
    const targetIndex = navState.index - 1;
    const entry = navState.entries[targetIndex];
    if (!entry) return;
    setNavState((prev) => ({ ...prev, index: targetIndex }));
    setLayoutMode(entry.layoutMode);
    setFocalNodeId(entry.focalNodeId);
    setSelectedNodeId(entry.selectedNodeId);
  };

  const handleGoForward = () => {
    if (!canGoForward) return;
    const targetIndex = navState.index + 1;
    const entry = navState.entries[targetIndex];
    if (!entry) return;
    setNavState((prev) => ({ ...prev, index: targetIndex }));
    setLayoutMode(entry.layoutMode);
    setFocalNodeId(entry.focalNodeId);
    setSelectedNodeId(entry.selectedNodeId);
  };

  const onFocusChangeRef = useRef(onFocusChange);
  onFocusChangeRef.current = onFocusChange;
  const reportedFocusId = layoutMode === 'solar_system' ? focalNodeId : null;
  useEffect(() => {
    onFocusChangeRef.current?.(reportedFocusId);
  }, [reportedFocusId]);
  useEffect(() => () => onFocusChangeRef.current?.(null), []);

  useEffect(() => {
    const nextSpecFocusId = viewFocusId;
    if (nextSpecFocusId !== prevSpecFocusIdRef.current) {
      prevSpecFocusIdRef.current = nextSpecFocusId;
      if (nextSpecFocusId) {
        navigateTo({
          layoutMode: 'solar_system',
          focalNodeId: nextSpecFocusId,
          selectedNodeId: nextSpecFocusId,
        });
      }
    }
  }, [viewFocusId]);

  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [connectEdgeType, setConnectEdgeType] = useState<string>('relates_to');
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeUndo, setNoticeUndo] = useState<{ run: () => Promise<void> } | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [nodeMenu, setNodeMenu] = useState<{ nodeId: string; x: number; y: number; width: number; height: number } | null>(null);
  const openNodeMenu = (node: ConstellationNode, point: ConstellationContextPoint) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    setNodeMenu({
      nodeId: node.id,
      x: point.clientX - rect.left,
      y: point.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    });
  };
  const closeNodeMenu = () => setNodeMenu(null);

  // Items waiting on the user, counted from the whole view's result so the number does not change as the map re-centers.
  const triageCountsForView = useMemo(() => triageCounts(result.nodes), [result.nodes]);
  const [triage, setTriage] = useState<{ items: ConstellationTriageItem[]; index: number; scope: TriageScope } | null>(null);
  const replyDraftIds = useReplyDraftIds();
  const { send: sendDrafts, sending: sendingDrafts, message: draftMessage, dismiss: dismissDraftMessage } = useSendReplyDrafts();
  // "Send drafts" first opens a review of exactly what would go out; the send itself happens from there.
  const [reviewingDrafts, setReviewingDrafts] = useState(false);
  const sendAllDrafts = () => setReviewingDrafts(true);
  const draftLabelFor = (entityId: string): ReplyDraftLabel => {
    const node = result.nodes.find((candidate) => candidate.id === entityId);
    return { name: node?.display_name ?? 'Item', taskTitle: node?.owner_task_title ?? node?.display_name ?? null };
  };
  const focusTriageItem = (item: ConstellationTriageItem) =>
    navigateTo({
      layoutMode: 'solar_system',
      focalNodeId: item.id,
      selectedNodeId: item.id,
      label: item.displayName,
    });
  const startTriage = (scope: TriageScope) => {
    const items: ConstellationTriageItem[] = buildTriageList(result.nodes, scope);
    if (items.length === 0) return;
    setNodeMenu(null);
    setTriage({ items, index: 0, scope });
    focusTriageItem(items[0]);
  };
  const stepTriage = (delta: number) => {
    if (!triage) return;
    const next = triage.index + delta;
    if (next < 0 || next >= triage.items.length) return;
    setTriage({ ...triage, index: next });
    focusTriageItem(triage.items[next]);
  };

  const [expandedNodeIds, setExpandedNodeIds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleNodeExpanded = (nodeId: string) => {
    setExpandedNodeIds((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const detailLevel = detail?.level ?? 0;
  const [gravity, setGravityState] = useState(loadGravity);
  const setGravity = (next: number) => {
    const clamped = clampGravity(next);
    setGravityState(clamped);
    saveGravity(clamped);
  };
  // The last Global Clusters layout, kept so rebuilding the scene for new data starts from where everything already is. A new layout epoch (an explicit reset) or a new gravity starts fresh, because a layout that starts from the old positions only nudges toward the new spacing.
  const layoutMemoryRef = useRef<{ epoch: string; gravity: number; memory: ForceLayoutMemory | null }>({ epoch: layoutEpoch, gravity, memory: null });
  const scene = useMemo(() => {
    if (layoutMemoryRef.current.epoch !== layoutEpoch || layoutMemoryRef.current.gravity !== gravity) layoutMemoryRef.current = { epoch: layoutEpoch, gravity, memory: null };
    const built = buildConstellationScene(result, {
      mode: layoutMode,
      focalNodeId,
      expandedNodeIds,
      detailLevel,
      previousLayout: layoutMemoryRef.current.memory,
      gravity,
    });
    if (built.layoutMemory) layoutMemoryRef.current.memory = mergeLayoutMemory(layoutMemoryRef.current.memory, built.layoutMemory);
    return built;
  }, [result, layoutMode, focalNodeId, expandedNodeIds, detailLevel, layoutEpoch, gravity]);
  // The lines between items are a drawing choice: hiding them leaves every item, label, and hover as it was. The inspector still lists each item's links, because it reads the full scene.
  const [showLinks, setShowLinks] = useState(true);
  const canvasScene = useMemo(
    () => (showLinks ? scene : { ...scene, edges: [] }),
    [scene, showLinks],
  );
  // The G chip sits before Show less and Show more. Gravity shapes only the Global Clusters layout, so the Solar System view has no use for it.
  const detailControls = (
    <>
      {scene.mode === 'clusters' && <ConstellationGravityControl gravity={gravity} onChange={setGravity} />}
      {detail && (
        <ConstellationDetailControls
          detail={detail}
          drawnCount={scene.nodes.length}
          candidateCount={scene.candidateCount ?? scene.nodes.length}
        />
      )}
    </>
  );
  const linksToggle = <ConstellationLinksToggle showLinks={showLinks} onShowLinksChange={setShowLinks} />;

  const nodeById = useMemo(() => {
    const map = new Map<string, ConstellationNode>();
    for (const node of scene.nodes) map.set(node.id, node);
    return map;
  }, [scene.nodes]);

  const menuNode = nodeMenu ? (nodeById.get(nodeMenu.nodeId) ?? null) : null;
  const selectedNode = selectedNodeId ? (nodeById.get(selectedNodeId) ?? null) : null;
  useMarkViewedWhileSelected(selectedNode, onGraphChanged);
  const connectSourceNode = connectSourceId ? (nodeById.get(connectSourceId) ?? null) : null;

  // Retain the most recently inspected node while the shared CollapsibleSidebar slides closed so its content fades out smoothly instead of snapping empty.
  const [retainedNode, setRetainedNode] = useState<ConstellationNode | null>(null);
  useEffect(() => {
    if (selectedNode) {
      setRetainedNode(selectedNode);
    }
  }, [selectedNode]);

  const inspectorNode = selectedNode ?? retainedNode;

  const connectedEdges = useMemo(() => {
    if (!inspectorNode) return [];
    return scene.edges.filter((e) => e.fromId === inspectorNode.id || e.toId === inspectorNode.id);
  }, [scene.edges, inspectorNode]);

  // An item was archived or deleted from the map. If it was the one being looked at, the view steps back to the overview before the data reloads, so nothing is left pointing at a node that is gone.
  const closeInspector = () => {
    navigateTo({
      layoutMode,
      focalNodeId,
      selectedNodeId: null,
      label: layoutMode === 'clusters' ? 'Global Clusters' : 'Focus Solar System',
    });
  };

  // A plain click on empty space means the user is no longer looking at the selected item, so its panel closes. While connecting, the click is left alone so a slip does not drop the pending link.
  const handleClickEmptySpace = () => {
    if (selectedNodeId === null || connectSourceId !== null) return;
    closeInspector();
  };

  const handleNodeRemoved: NodeRemovedHandler = (removed, message, undo) => {
    setNotice(message);
    setNoticeUndo(undo ? { run: undo } : null);
    setConnectSourceId((prev) => (prev === removed.id ? null : prev));
    if (selectedNodeId === removed.id || focalNodeId === removed.id) {
      navigateTo({ layoutMode: 'clusters', focalNodeId: null, selectedNodeId: null, label: 'Global Clusters' });
    }
    onGraphChanged();
  };

  const handleConnectTarget = async (target: ConstellationNode) => {
    if (!connectSourceId || connectSourceId === target.id) return;
    const sourceName = connectSourceNode?.displayName ?? 'source';
    setConnectSourceId(null);
    setNotice(`Linking "${sourceName}" to "${target.displayName}"...`);
    try {
      await createGraphEdge({
        from_entity_id: connectSourceId,
        to_entity_id: target.id,
        edge_type: connectEdgeType,
        reason: 'Linked in Pensieve Constellation',
      });
      setNotice(`Linked "${sourceName}" to "${target.displayName}".`);
      onGraphChanged();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not link entities.');
    }
  };

  // The notice with its Undo floats at the top left of the map. When nothing is left to draw there is no map to float on, so it keeps its place above the empty message instead of disappearing with its Undo.
  const noticeBanner = (floating: boolean) =>
    notice && !connectSourceNode ? (
      <div className={`constellation-banner constellation-banner--compact${floating ? ' constellation-banner--toast' : ''}`} role="status">
        <span>{notice}</span>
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
    ) : null;

  return (
    <div className="constellation-root">
      {connectSourceNode && (
        <div className="constellation-banner" role="status">
          <div className="constellation-banner__main">
            <span>
              Connect mode: click another node on the map to link it with{' '}
              <span className="constellation-banner__emphasis">{connectSourceNode.displayName}</span> as
            </span>
            <TokenizedSelect
              ariaLabel="Relationship type"
              className="shared-graph-select-trigger"
              value={connectEdgeType}
              options={CONNECT_EDGE_TYPES}
              onValueChange={setConnectEdgeType}
            />
          </div>
          <button type="button" className="shared-graph-btn" onClick={() => setConnectSourceId(null)}>
            Cancel
          </button>
        </div>
      )}

      {/* The navigation controls have a bar of their own above the map, so nothing sits on top of the canvas. */}
      <ConstellationMapControls
        layoutMode={layoutMode}
        onLayoutModeChange={(mode) =>
          navigateTo({
            layoutMode: mode,
            focalNodeId,
            selectedNodeId,
            label: mode === 'solar_system' ? 'Focus Solar System' : 'Global Clusters',
          })
        }
        rendererMode={rendererMode}
        onRendererModeChange={(mode) => {
          setRendererMode(mode);
          setNotice(null);
        }}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        backTitle={prevNavEntry?.label ? `Back: ${prevNavEntry.label}` : 'Back'}
        forwardTitle={nextNavEntry?.label ? `Forward: ${nextNavEntry.label}` : 'Forward'}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        hubCandidates={scene.hubCandidates}
        centerId={layoutMode === 'solar_system' ? scene.focalNodeId : null}
        onCenterOn={(hub) =>
          navigateTo({
            layoutMode: 'solar_system',
            focalNodeId: hub.id,
            selectedNodeId: hub.id,
            label: hub.displayName,
          })
        }
        decisionCount={triageCountsForView.decisions}
        waitingCount={triageCountsForView.all}
        triageActive={triage !== null}
        onStartTriage={startTriage}
        onEndTriage={() => setTriage(null)}
        draftCount={replyDraftIds.length}
        sendingDrafts={sendingDrafts}
        onSendDrafts={sendAllDrafts}
        draftMessage={draftMessage}
        onDismissDraftMessage={dismissDraftMessage}
      />

      {reviewingDrafts && (
        <ReplyDraftsReviewDialog
          labelFor={draftLabelFor}
          onSend={() => sendDrafts(replyDraftIds)}
          onClose={() => setReviewingDrafts(false)}
          onEdit={(entityId) => {
            const node = result.nodes.find((candidate) => candidate.id === entityId);
            if (node) focusTriageItem({ id: node.id, displayName: node.display_name, entityType: node.entity_type });
          }}
        />
      )}

      {scene.nodes.length === 0 ? (
        // The map stays mounted, with its controls and history, when a live change leaves nothing to show, so the user is never moved to another view unprompted.
        <>
          {noticeBanner(false)}
          <div className="pensieve-empty">
            <p>No entities match the current filter to render in the Constellation view.</p>
          </div>
        </>
      ) : (
        <div className="constellation-stage">
          <CollapsibleSidebar
            expanded={Boolean(selectedNode)}
            side="start"
            className="constellation-inspector-sidebar"
            ariaLabel={inspectorNode ? `Inspector for ${inspectorNode.displayName}` : 'Node inspector'}
            resizable={{
              defaultWidth: 326,
              minWidth: 240,
              maxWidth: 520,
              storageKey: 'basil.sidebar.constellation-inspector.width',
              ariaLabel: 'Resize node inspector',
            }}
            collapsedContent={null}
          >
            <ConstellationInspector
              node={inspectorNode}
              connectedEdges={connectedEdges}
              linkedCount={inspectorNode ? (scene.linkedCountById.get(inspectorNode.id) ?? connectedEdges.length) : 0}
              isExpanded={Boolean(inspectorNode && expandedNodeIds.has(inspectorNode.id))}
              onToggleExpanded={inspectorNode ? () => toggleNodeExpanded(inspectorNode.id) : undefined}
              nodeById={nodeById}
              isConnecting={Boolean(inspectorNode && connectSourceId === inspectorNode.id)}
              navigation={navigation}
              onClose={() => {
                closeInspector();
                setConnectSourceId(null);
              }}
              onFocusHere={(node) =>
                navigateTo({
                  layoutMode: 'solar_system',
                  focalNodeId: node.id,
                  selectedNodeId: node.id,
                  label: node.displayName,
                })
              }
              onToggleConnectMode={(node) =>
                setConnectSourceId((prev) => (prev === node.id ? null : node.id))
              }
              onSelectNeighbor={(neighbor) =>
                navigateTo({
                  layoutMode,
                  focalNodeId,
                  selectedNodeId: neighbor.id,
                  label: neighbor.displayName,
                })
              }
              onGraphChanged={onGraphChanged}
              onRemoved={handleNodeRemoved}
            />
          </CollapsibleSidebar>

          <div className="constellation-viewport" ref={viewportRef}>
            {noticeBanner(true)}
            {rendererMode === '2d' ? (
              <ConstellationSvgCanvas
                scene={canvasScene}
                detailControls={detailControls}
                linksToggle={linksToggle}
                selectedNodeId={selectedNodeId}
                connectSourceId={connectSourceId}
                onSelectNode={(node) =>
                  navigateTo({
                    layoutMode,
                    focalNodeId,
                    selectedNodeId: node.id,
                    label: node.displayName,
                  })
                }
                onFocusNode={(node) =>
                  navigateTo({
                    layoutMode: 'solar_system',
                    focalNodeId: node.id,
                    selectedNodeId: node.id,
                    label: node.displayName,
                  })
                }
                onConnectTarget={(target) => void handleConnectTarget(target)}
                onClickEmptySpace={handleClickEmptySpace}
                onNodeContextMenu={openNodeMenu}
              />
            ) : (
              <Suspense
                fallback={
                  <div className="constellation-loading" role="status">
                    Loading 3D WebGL Constellation...
                  </div>
                }
              >
                <LazyConstellation3dCanvas
                  scene={canvasScene}
                  detailControls={detailControls}
                  linksToggle={linksToggle}
                  layoutSignature={`${layoutMode}::${focalNodeId ?? ''}::${layoutEpoch}`}
                  selectedNodeId={selectedNodeId}
                  connectSourceId={connectSourceId}
                  onSelectNode={(node) =>
                    navigateTo({
                      layoutMode,
                      focalNodeId,
                      selectedNodeId: node.id,
                      label: node.displayName,
                    })
                  }
                  onFocusNode={(node) =>
                    navigateTo({
                      layoutMode: 'solar_system',
                      focalNodeId: node.id,
                      selectedNodeId: node.id,
                      label: node.displayName,
                    })
                  }
                  onConnectTarget={(target) => void handleConnectTarget(target)}
                  onClickEmptySpace={handleClickEmptySpace}
                  onNodeContextMenu={openNodeMenu}
                  onWebGLFallback={(reason) => {
                    setRendererMode('2d');
                    setNotice(reason);
                  }}
                />
              </Suspense>
            )}

            {nodeMenu && menuNode && (
              <ConstellationNodeActionMenu
                node={menuNode}
                anchor={{ x: nodeMenu.x, y: nodeMenu.y }}
                viewportSize={{ width: nodeMenu.width, height: nodeMenu.height }}
                isConnecting={connectSourceId === menuNode.id}
                navigation={navigation}
                onInspect={(node) =>
                  navigateTo({ layoutMode, focalNodeId, selectedNodeId: node.id, label: node.displayName })
                }
                onFocusHere={(node) =>
                  navigateTo({ layoutMode: 'solar_system', focalNodeId: node.id, selectedNodeId: node.id, label: node.displayName })
                }
                onToggleConnect={(node) => setConnectSourceId((prev) => (prev === node.id ? null : node.id))}
                onRemoved={handleNodeRemoved}
                onClose={closeNodeMenu}
              />
            )}

            {triage && (
              <ConstellationTriagePanel
                items={triage.items}
                scope={triage.scope}
                index={triage.index}
                onPrevious={() => stepTriage(-1)}
                onNext={() => stepTriage(1)}
                onEnd={() => setTriage(null)}
                draftCount={replyDraftIds.length}
                sendingDrafts={sendingDrafts}
                onSendDrafts={sendAllDrafts}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
