import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import {
  getSpotlightSets,
  type ConstellationEdge,
  type ConstellationNode,
  type ConstellationScene,
} from './constellationScene';
import ConstellationLegend from './ConstellationLegend';

export interface ConstellationSvgCanvasProps {
  scene: ConstellationScene;
  selectedNodeId: string | null;
  connectSourceId: string | null;
  onSelectNode: (node: ConstellationNode) => void;
  onFocusNode: (node: ConstellationNode) => void;
  onConnectTarget: (target: ConstellationNode) => void;
}

const ENTITY_TYPE_LABELS: Record<string, string> = {
  agent_task: 'Agent task',
  checklist_item: 'Checklist item',
  todo: 'To-do',
  meeting: 'Meeting',
  conversation: 'Conversation',
  contact: 'Contact',
  external_record: 'External link',
  topic: 'Topic',
  concept: 'Concept',
};

const EDGE_TYPE_LABELS: Record<string, string> = {
  belongs_to: 'Belongs to',
  touches: 'Touches',
  derived_from: 'Derived from',
  relates_to: 'Related to',
  annotates: 'Note on',
  blocks: 'Blocks',
  depends_on: 'Depends on',
  about: 'About',
  mentions: 'Mentions',
};

function formatEntityLabel(raw: string): string {
  if (ENTITY_TYPE_LABELS[raw]) return ENTITY_TYPE_LABELS[raw];
  const clean = raw.replace(/_/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : raw;
}

function formatEdgeLabel(raw: string): string {
  if (EDGE_TYPE_LABELS[raw]) return EDGE_TYPE_LABELS[raw];
  const clean = raw.replace(/_/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : raw;
}

function truncateLabel(text: string, maxLen = 24): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function computeCurvedEdge(src: ConstellationNode, dst: ConstellationNode, edgeIndex: number) {
  const mx = (src.x + dst.x) / 2;
  const my = (src.y + dst.y) / 2;
  const dx = dst.x - src.x;
  const dy = dst.y - src.y;
  const dist = Math.hypot(dx, dy) || 1;
  // Subtle organic arc perpendicular to the chord so parallel/crossing links separate cleanly.
  const sign = edgeIndex % 2 === 0 ? 1 : -1;
  const curveOffset = Math.min(28, dist * 0.11) * sign;
  const cx = mx + (-dy / dist) * curveOffset;
  const cy = my + (dx / dist) * curveOffset;
  // Point at t = 0.5 on quadratic Bézier for crisp edge label placement.
  const labelX = 0.25 * src.x + 0.5 * cx + 0.25 * dst.x;
  const labelY = 0.25 * src.y + 0.5 * cy + 0.25 * dst.y;
  return {
    path: `M ${src.x.toFixed(1)} ${src.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${dst.x.toFixed(1)} ${dst.y.toFixed(1)}`,
    labelX,
    labelY,
  };
}

export default function ConstellationSvgCanvas({
  scene,
  selectedNodeId,
  connectSourceId,
  onSelectNode,
  onFocusNode,
  onConnectTarget,
}: ConstellationSvgCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 920, height: 680 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const syncSize = () => {
      const w = Math.max(320, Math.round(el.clientWidth));
      const h = Math.max(260, Math.round(el.clientHeight));
      setViewport((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    syncSize();
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const nodeById = useMemo(() => {
    const map = new Map<string, ConstellationNode>();
    for (const node of scene.nodes) map.set(node.id, node);
    return map;
  }, [scene.nodes]);

  const spotlight = useMemo(
    () => getSpotlightSets(scene, hoveredId ?? selectedNodeId),
    [scene, hoveredId, selectedNodeId],
  );

  // Prevent crowded outer rings from turning into overlapping text walls while keeping high-signal labels visible at a glance.
  const alwaysLabeledIds = useMemo(() => {
    const ids = new Set<string>();
    const countsByRing: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const node of scene.nodes) {
      countsByRing[node.ring] = (countsByRing[node.ring] ?? 0) + 1;
    }
    const sorted = [...scene.nodes].sort((a, b) => b.degree - a.degree);
    const ringBudget: Record<number, number> = { 2: 10, 3: 8 };
    for (const node of sorted) {
      if (node.isFocal || node.ring <= 1 || node.tone === 'hub' || (countsByRing[node.ring] ?? 0) <= 12) {
        ids.add(node.id);
      } else if ((ringBudget[node.ring] ?? 0) > 0) {
        ids.add(node.id);
        ringBudget[node.ring] -= 1;
      }
    }
    return ids;
  }, [scene.nodes]);

  const curvedEdges = useMemo(
    () =>
      scene.edges
        .map((edge, idx) => {
          const src = nodeById.get(edge.fromId);
          const dst = nodeById.get(edge.toId);
          if (!src || !dst) return null;
          return {
            edge,
            ...computeCurvedEdge(src, dst, idx),
          };
        })
        .filter((item): item is { edge: ConstellationEdge; path: string; labelX: number; labelY: number } => item !== null),
    [nodeById, scene.edges],
  );

  const handleWheel = (event: WheelEvent<SVGSVGElement>) => {
    event.preventDefault();
    const factor = event.deltaY > 0 ? 0.9 : 1.1;
    setZoom((prev) => Math.max(0.45, Math.min(2.8, Number((prev * factor).toFixed(3)))));
  };

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if ((event.target as Element).closest('[data-constellation-node="true"]')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    const scaleX = viewWidth / Math.max(1, viewport.width);
    const scaleY = viewHeight / Math.max(1, viewport.height);
    const dx = (event.clientX - dragRef.current.startX) * scaleX;
    const dy = (event.clientY - dragRef.current.startY) * scaleY;
    setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const resetCamera = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Match the container's live aspect ratio around a 760-unit base vertical world span so stretching the window reveals more canvas naturally.
  const aspect = viewport.width / Math.max(1, viewport.height);
  const baseHeight = 760;
  const viewHeight = baseHeight / zoom;
  const viewWidth = Math.max(baseHeight * aspect, 620) / zoom;
  const viewBox = `${(-viewWidth / 2 - pan.x).toFixed(1)} ${(-viewHeight / 2 - pan.y).toFixed(1)} ${viewWidth.toFixed(1)} ${viewHeight.toFixed(1)}`;

  return (
    <div ref={wrapRef} className="constellation-canvas-wrap">
      <div className="constellation-zoom-controls" role="group" aria-label="Map zoom controls">
        <button
          type="button"
          className="graph-lens-btn graph-lens-btn--subtle"
          aria-label="Zoom in"
          onClick={() => setZoom((z) => Math.min(2.8, Number((z * 1.2).toFixed(3))))}
        >
          +
        </button>
        <button
          type="button"
          className="graph-lens-btn graph-lens-btn--subtle"
          aria-label="Zoom out"
          onClick={() => setZoom((z) => Math.max(0.45, Number((z / 1.2).toFixed(3))))}
        >
          −
        </button>
        <button
          type="button"
          className="graph-lens-btn graph-lens-btn--subtle"
          onClick={resetCamera}
        >
          Reset
        </button>
      </div>

      <svg
        className="constellation-svg"
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Interactive work constellation map"
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <defs>
          {/* Theme-aware radial sphere gradients so nodes pop cleanly on light, dark, and metallic themes */}
          <radialGradient id="constellation-grad-hub" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--primary) 72%, white)" />
            <stop offset="100%" stopColor="var(--primary)" />
          </radialGradient>
          <radialGradient id="constellation-grad-attention" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--warning-base, var(--primary)) 65%, white)" />
            <stop offset="100%" stopColor="var(--warning-base, var(--primary))" />
          </radialGradient>
          <radialGradient id="constellation-grad-active" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--secondary) 72%, white)" />
            <stop offset="100%" stopColor="color-mix(in srgb, var(--secondary) 92%, var(--primary))" />
          </radialGradient>
          <radialGradient id="constellation-grad-context" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--success-base, var(--notice-base, var(--primary))) 68%, white)" />
            <stop offset="100%" stopColor="var(--success-base, var(--notice-base, var(--primary)))" />
          </radialGradient>
          <radialGradient id="constellation-grad-done" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--text-secondary) 55%, var(--background-primary))" />
            <stop offset="100%" stopColor="color-mix(in srgb, var(--text-secondary) 85%, var(--background-primary))" />
          </radialGradient>
          <radialGradient id="constellation-grad-rule-danger" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--error-base) 76%, white)" />
            <stop offset="100%" stopColor="var(--error-base)" />
          </radialGradient>
          <radialGradient id="constellation-grad-rule-warning" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--warning-base, var(--primary)) 76%, white)" />
            <stop offset="100%" stopColor="var(--warning-base, var(--primary))" />
          </radialGradient>
          <radialGradient id="constellation-grad-rule-success" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--success-base, var(--primary)) 74%, white)" />
            <stop offset="100%" stopColor="var(--success-base, var(--primary))" />
          </radialGradient>
          <radialGradient id="constellation-grad-rule-primary" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--primary) 78%, white)" />
            <stop offset="100%" stopColor="var(--primary)" />
          </radialGradient>
          <radialGradient id="constellation-grad-rule-secondary" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--secondary) 72%, white)" />
            <stop offset="100%" stopColor="var(--secondary)" />
          </radialGradient>
          <radialGradient id="constellation-grad-rule-muted" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--text-secondary) 48%, var(--background-primary))" />
            <stop offset="100%" stopColor="color-mix(in srgb, var(--text-secondary) 76%, var(--background-primary))" />
          </radialGradient>
          <filter id="constellation-focal-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Concentric orbital rings in solar-system mode */}
        {scene.rings.map((ring) => {
          const pillW = Math.max(76, ring.label.length * 6.4 + 16);
          return (
            <g key={ring.ring} className="constellation-orbit-group">
              <circle
                cx={0}
                cy={0}
                r={ring.radius}
                className="constellation-orbit-ring"
              />
              <rect
                x={-pillW / 2}
                y={-ring.radius - 11}
                width={pillW}
                height={18}
                rx={9}
                className="constellation-orbit-pill"
              />
              <text
                x={0}
                y={-ring.radius + 1.5}
                textAnchor="middle"
                className="constellation-orbit-label"
              >
                {ring.label}
              </text>
            </g>
          );
        })}

        {/* Curved quadratic Bézier edges */}
        {curvedEdges.map(({ edge, path, labelX, labelY }) => {
          const isSpotlightEdge = Boolean(spotlight && spotlight.edgeIds.has(edge.id));
          const highlighted = !spotlight || isSpotlightEdge;
          const isSuggested = edge.state === 'suggested';
          const edgeLabel = formatEdgeLabel(edge.edgeType);
          const edgePillW = Math.max(52, edgeLabel.length * 5.8 + 12);
          return (
            <g
              key={edge.id}
              className={`constellation-edge${isSpotlightEdge ? ' is-spotlight' : ''}${highlighted ? '' : ' is-dimmed'}`}
            >
              <path
                d={path}
                className={`constellation-edge__line${isSuggested ? ' is-suggested' : ''}`}
              />
              {isSpotlightEdge && (
                <g transform={`translate(${labelX.toFixed(1)}, ${labelY.toFixed(1)})`}>
                  <rect
                    x={-edgePillW / 2}
                    y={-9}
                    width={edgePillW}
                    height={16}
                    rx={5}
                    className="constellation-edge__label-bg"
                  />
                  <text
                    x={0}
                    y={2.5}
                    textAnchor="middle"
                    className="constellation-edge__label"
                  >
                    {edgeLabel}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {/* Nodes */}
        {scene.nodes.map((node) => {
          const highlighted = !spotlight || spotlight.nodeIds.has(node.id);
          const isSelected = node.id === selectedNodeId;
          const isConnectSource = node.id === connectSourceId;
          const showLabel =
            zoom >= 1.35
            || alwaysLabeledIds.has(node.id)
            || isSelected
            || isConnectSource
            || hoveredId === node.id
            || (spotlight !== null && spotlight.nodeIds.has(node.id));
          const shortName = truncateLabel(node.displayName, node.isFocal ? 28 : 21);
          const subLabel = formatEntityLabel(node.entityType);
          const pillWidth = Math.max(shortName.length * 6.3, subLabel.length * 5.5) + 16;

          return (
            <g
              key={node.id}
              data-constellation-node="true"
              transform={`translate(${node.x.toFixed(1)}, ${node.y.toFixed(1)})`}
              className={`constellation-node constellation-node--${node.tone}${node.isFocal ? ' is-focal' : ''}${isSelected ? ' is-selected' : ''}${isConnectSource ? ' is-connect-source' : ''}${highlighted ? '' : ' is-dimmed'}`}
              tabIndex={0}
              role="button"
              aria-label={`${node.displayName} (${subLabel})`}
              onMouseEnter={() => setHoveredId(node.id)}
              onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
              onClick={() => {
                if (connectSourceId && connectSourceId !== node.id) {
                  onConnectTarget(node);
                } else {
                  onSelectNode(node);
                }
              }}
              onDoubleClick={() => onFocusNode(node)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  if (connectSourceId && connectSourceId !== node.id) {
                    onConnectTarget(node);
                  } else {
                    onSelectNode(node);
                  }
                }
              }}
            >
              {(node.waitingOnUser || (node.severityNum ?? 0) >= 3 || isSelected || isConnectSource || (node.renderStyle && node.renderStyle.glow !== 'none')) && (
                <circle
                  cx={0}
                  cy={0}
                  r={node.radius + (node.renderStyle && node.renderStyle.glow !== 'none' ? 7 : 5)}
                  className={`constellation-node__halo${node.renderStyle?.color ? ` constellation-node__halo--${node.renderStyle.color}` : ''}${node.renderStyle?.glow === 'pulse' ? ' is-pulsing' : ''}`}
                />
              )}
              <circle
                cx={0}
                cy={0}
                r={node.radius}
                fill={node.renderStyle?.color ? `url(#constellation-grad-rule-${node.renderStyle.color})` : `url(#constellation-grad-${node.tone})`}
                fillOpacity={node.renderStyle?.opacity ?? 1}
                filter={node.isFocal || isSelected || (node.renderStyle && node.renderStyle.glow !== 'none') ? 'url(#constellation-focal-glow)' : undefined}
                className="constellation-node__body"
              />
              <circle
                cx={0}
                cy={0}
                r={Math.max(2, node.radius - 2)}
                className="constellation-node__rim"
              />
              {node.effortNum !== null && node.effortNum > 0 && (
                <text
                  x={0}
                  y={3.5}
                  textAnchor="middle"
                  className="constellation-node__effort"
                >
                  {Math.round(node.effortNum)}
                </text>
              )}
              {showLabel && (
                <g transform={`translate(0, ${node.radius + 8})`}>
                  <rect
                    x={-pillWidth / 2}
                    y={0}
                    width={pillWidth}
                    height={28}
                    rx={6}
                    className="constellation-node__label-bg"
                  />
                  <text
                    x={0}
                    y={12}
                    textAnchor="middle"
                    className="constellation-node__label"
                  >
                    {shortName}
                  </text>
                  <text
                    x={0}
                    y={23}
                    textAnchor="middle"
                    className="constellation-node__sublabel"
                  >
                    {subLabel}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      <ConstellationLegend dynamicItems={scene.dynamicLegendItems} />
    </div>
  );
}
