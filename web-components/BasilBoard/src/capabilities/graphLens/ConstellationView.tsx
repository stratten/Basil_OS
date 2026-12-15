import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import CollapsibleSidebar from '@shared/disclosure/CollapsibleSidebar';
import '@shared/disclosure/collapsible-sidebar.css';
import TokenizedSelect from '@shared/inputs/TokenizedSelect';
import { createGraphEdge } from '@shared/graph/entityGraphApi';
import type { GraphNavigationAdapter } from '@shared/graph/types';
import type { GraphViewResult } from './graphLensApi';
import {
  buildConstellationScene,
  type ConstellationMode,
  type ConstellationNode,
} from './constellationScene';
import ConstellationInspector from './ConstellationInspector';
import ConstellationSvgCanvas from './ConstellationSvgCanvas';
import './ConstellationView.css';

const LazyConstellation3dCanvas = lazy(() => import('./Constellation3dCanvas'));

export interface ConstellationViewProps {
  result: GraphViewResult;
  navigation: GraphNavigationAdapter;
  onGraphChanged: () => void;
}

const CONNECT_EDGE_TYPES = [
  { value: 'relates_to', label: 'Related to' },
  { value: 'belongs_to', label: 'Belongs to' },
  { value: 'blocks', label: 'Blocks' },
  { value: 'depends_on', label: 'Depends on' },
  { value: 'about', label: 'About' },
] as const;

export default function ConstellationView({
  result,
  navigation,
  onGraphChanged,
}: ConstellationViewProps) {
  const [rendererMode, setRendererMode] = useState<'2d' | '3d'>('2d');
  const [layoutMode, setLayoutMode] = useState<ConstellationMode>('solar_system');
  const [focalNodeId, setFocalNodeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [connectEdgeType, setConnectEdgeType] = useState<string>('relates_to');
  const [notice, setNotice] = useState<string | null>(null);

  const scene = useMemo(
    () => buildConstellationScene(result, { mode: layoutMode, focalNodeId }),
    [result, layoutMode, focalNodeId],
  );

  const nodeById = useMemo(() => {
    const map = new Map<string, ConstellationNode>();
    for (const node of scene.nodes) map.set(node.id, node);
    return map;
  }, [scene.nodes]);

  const selectedNode = selectedNodeId ? (nodeById.get(selectedNodeId) ?? null) : null;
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
        reason: 'Linked in Work Map Constellation',
      });
      setNotice(`Linked "${sourceName}" to "${target.displayName}".`);
      onGraphChanged();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not link entities.');
    }
  };

  if (scene.nodes.length === 0) {
    return (
      <div className="graph-lens-empty">
        <p>No entities match the current filter to render in the Constellation view.</p>
      </div>
    );
  }

  return (
    <div className="constellation-root">
      <div className="constellation-toolbar">
        <div className="graph-lens-segmented" role="group" aria-label="Constellation layout">
          <button
            type="button"
            className={`graph-lens-seg-btn${layoutMode === 'solar_system' ? ' graph-lens-seg-btn--active' : ''}`}
            aria-pressed={layoutMode === 'solar_system'}
            onClick={() => setLayoutMode('solar_system')}
          >
            Focus Solar System
          </button>
          <button
            type="button"
            className={`graph-lens-seg-btn${layoutMode === 'clusters' ? ' graph-lens-seg-btn--active' : ''}`}
            aria-pressed={layoutMode === 'clusters'}
            onClick={() => setLayoutMode('clusters')}
          >
            Global Clusters
          </button>
        </div>

        <div className="graph-lens-segmented" role="group" aria-label="Constellation renderer">
          <button
            type="button"
            className={`graph-lens-seg-btn${rendererMode === '2d' ? ' graph-lens-seg-btn--active' : ''}`}
            aria-pressed={rendererMode === '2d'}
            onClick={() => {
              setRendererMode('2d');
              setNotice(null);
            }}
          >
            2D SVG
          </button>
          <button
            type="button"
            className={`graph-lens-seg-btn${rendererMode === '3d' ? ' graph-lens-seg-btn--active' : ''}`}
            aria-pressed={rendererMode === '3d'}
            onClick={() => {
              setRendererMode('3d');
              setNotice(null);
            }}
          >
            3D WebGL
          </button>
        </div>

        {layoutMode === 'solar_system' && scene.hubCandidates.length > 0 && (
          <div className="constellation-hub-strip" role="group" aria-label="Focus solar system hub">
            <span className="constellation-hub-strip__label">Center</span>
            {scene.hubCandidates.slice(0, 5).map((hub) => (
              <button
                key={hub.id}
                type="button"
                className={`graph-lens-btn graph-lens-btn--subtle constellation-hub-strip__btn${scene.focalNodeId === hub.id ? ' graph-lens-btn--active' : ''}`}
                title={hub.displayName}
                onClick={() => {
                  setFocalNodeId(hub.id);
                  setSelectedNodeId(hub.id);
                }}
              >
                {hub.displayName}
              </button>
            ))}
          </div>
        )}
      </div>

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

      {notice && !connectSourceNode && (
        <div className="constellation-banner" role="status">
          <span>{notice}</span>
          <button type="button" className="shared-graph-btn" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="constellation-stage">
        {rendererMode === '2d' ? (
          <ConstellationSvgCanvas
            scene={scene}
            selectedNodeId={selectedNodeId}
            connectSourceId={connectSourceId}
            onSelectNode={(node) => setSelectedNodeId(node.id)}
            onFocusNode={(node) => {
              setLayoutMode('solar_system');
              setFocalNodeId(node.id);
              setSelectedNodeId(node.id);
            }}
            onConnectTarget={(target) => void handleConnectTarget(target)}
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
              scene={scene}
              layoutSignature={`${layoutMode}::${focalNodeId ?? ''}`}
              selectedNodeId={selectedNodeId}
              connectSourceId={connectSourceId}
              onSelectNode={(node) => setSelectedNodeId(node.id)}
              onFocusNode={(node) => {
                setLayoutMode('solar_system');
                setFocalNodeId(node.id);
                setSelectedNodeId(node.id);
              }}
              onConnectTarget={(target) => void handleConnectTarget(target)}
              onWebGLFallback={(reason) => {
                setRendererMode('2d');
                setNotice(reason);
              }}
            />
          </Suspense>
        )}

        <CollapsibleSidebar
          expanded={Boolean(selectedNode)}
          side="end"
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
            nodeById={nodeById}
            isConnecting={Boolean(inspectorNode && connectSourceId === inspectorNode.id)}
            navigation={navigation}
            onClose={() => {
              setSelectedNodeId(null);
              setConnectSourceId(null);
            }}
            onFocusHere={(node) => {
              setLayoutMode('solar_system');
              setFocalNodeId(node.id);
              setSelectedNodeId(node.id);
            }}
            onToggleConnectMode={(node) =>
              setConnectSourceId((prev) => (prev === node.id ? null : node.id))
            }
            onSelectNeighbor={(neighbor) => setSelectedNodeId(neighbor.id)}
            onGraphChanged={onGraphChanged}
          />
        </CollapsibleSidebar>
      </div>
    </div>
  );
}
