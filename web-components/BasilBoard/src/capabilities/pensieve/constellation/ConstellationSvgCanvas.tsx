import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import {
  entityNeedsAnswer,
  getSpotlightSets,
  isPausedAgentTask,
  isRunningAgentTask,
  taskAwaitsUser,
  nodeNeedsAttention,
  type ConstellationEdge,
  type ConstellationNode,
  type ConstellationScene,
} from './constellationScene';
import { nodeStateRing } from './constellationNodeModel';
import type { ConstellationContextPoint } from './constellationTypes';
import { formatEntityTypeLabel } from '../pensieveEntityTypeLabels';
import ConstellationFollowUpBadge from './ConstellationFollowUpBadge';
import ConstellationLegend from './ConstellationLegend';
import ConstellationNodeGlass, { CONSTELLATION_GLASS_GRADIENT_ID } from './ConstellationNodeGlass';
import { labelPriority, mapScreenScale, selectVisibleLabels } from './constellationLabelCulling';
import { entityTypeColor } from './constellationTypePalette';
import { MAX_ZOOM, MIN_ZOOM, fitMapView, mapViewBox, wheelZoomFactor, zoomAboutPoint, type MapView } from './constellationViewport';

/** Safari's pinch event: the scale since the gesture began, and where the fingers are. Not in the DOM typings. */
interface SafariGestureEvent extends Event {
  scale: number;
  clientX?: number;
  clientY?: number;
}

export interface ConstellationSvgCanvasProps {
  scene: ConstellationScene;
  /** Show less and show more, with the count they change. Shown before zoom. */
  detailControls?: ReactNode;
  /** The links toggle. Shown beside reset. */
  linksToggle?: ReactNode;
  selectedNodeId: string | null;
  connectSourceId: string | null;
  onSelectNode: (node: ConstellationNode) => void;
  onFocusNode: (node: ConstellationNode) => void;
  onConnectTarget: (target: ConstellationNode) => void;
  /** A single click on empty space, which is not a drag to pan the view. */
  onClickEmptySpace?: () => void;
  /** A right-click on an item. The browser's own menu is suppressed when this is provided. */
  onNodeContextMenu?: (node: ConstellationNode, point: ConstellationContextPoint) => void;
}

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

function formatEdgeLabel(raw: string): string {
  if (EDGE_TYPE_LABELS[raw]) return EDGE_TYPE_LABELS[raw];
  const clean = raw.replace(/_/g, ' ').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : raw;
}

/** Idle checklist steps scale HSL saturation by the same factor as IDLE_STEP_SATURATION_SCALE in the 3D canvas. */
const IDLE_STEP_SATURATION_SCALE = 0.62;

function idleStepColor(color: string): string {
  return `hsl(from ${color} h calc(s * ${IDLE_STEP_SATURATION_SCALE}) l)`;
}

function typeGradientId(entityType: string): string {
  return `constellation-grad-type-${entityType.replace(/[^A-Za-z0-9_-]/g, '-')}`;
}

function truncateLabel(text: string, maxLen = 24): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

const LABEL_HEIGHT_PX = 28;



function labelText(node: ConstellationNode): { shortName: string; subLabel: string; pillWidth: number } {
  const shortName = truncateLabel(node.displayName, node.isFocal ? 28 : 21);
  const subLabel = formatEntityTypeLabel(node.entityType);
  const pillWidth = Math.max(shortName.length * 6.3, subLabel.length * 5.5) + 16;
  return { shortName, subLabel, pillWidth };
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
  detailControls,
  linksToggle,
  selectedNodeId,
  connectSourceId,
  onSelectNode,
  onFocusNode,
  onConnectTarget,
  onClickEmptySpace,
  onNodeContextMenu,
}: ConstellationSvgCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 920, height: 680 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  // The latest view, kept current inside the gesture handlers so several wheel events in one frame build on each other instead of on a stale render.
  const viewRef = useRef<MapView>({ zoom: 1, pan: { x: 0, y: 0 } });
  const aspectRef = useRef(1);

  // The viewBox spans a fixed number of world units, so one world unit covers a different number of screen pixels in every window size. Labels are drawn in screen pixels and divided by this scale, which keeps them one fixed size however the pane is sized or zoomed.
  const aspect = viewport.width / Math.max(1, viewport.height);
  const screenScale = mapScreenScale(viewport.width, viewport.height, zoom);
  const labelScale = (1 / screenScale).toFixed(4);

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

  const typeGradients = useMemo(() => {
    const types = new Set(scene.nodes.map((node) => node.entityType));
    return [...types].map((entityType) => ({ id: typeGradientId(entityType), color: entityTypeColor(entityType) }));
  }, [scene.nodes]);

  const spotlight = useMemo(
    () => getSpotlightSets(scene, hoveredId ?? selectedNodeId),
    [scene, hoveredId, selectedNodeId],
  );

  // Labels keep a constant on-screen size, and a greedy pass shows the highest-priority ones that do not overlap, so zooming in reveals more instead of piling text on text.
  const visibleLabelIds = useMemo(
    () => selectVisibleLabels(
      scene.nodes.map((node) => {
        const text = labelText(node);
        return {
          id: node.id,
          x: node.x,
          y: node.y,
          radius: node.radius,
          width: text.pillWidth,
          height: LABEL_HEIGHT_PX,
          forced: node.id === selectedNodeId || node.id === connectSourceId || node.id === hoveredId,
          priority: labelPriority({
            isFocal: node.isFocal,
            needsAttention: nodeNeedsAttention(node),
            isHub: node.tone === 'hub',
            inSpotlight: spotlight !== null && spotlight.nodeIds.has(node.id),
            degree: node.degree,
            ring: node.ring,
          }),
        };
      }),
      screenScale,
    ),
    [connectSourceId, hoveredId, scene.nodes, selectedNodeId, spotlight, screenScale],
  );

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

  viewRef.current = { zoom, pan };
  aspectRef.current = aspect;

  // Zoom closes in on whatever the pointer is over: the map point under it stays put on screen. The listeners are native and not passive so they can stop the page from scrolling or pinch-zooming itself. Chromium reports a trackpad pinch as a wheel event with the control key held; Safari and the native client report it as gesture events.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;

    const applyZoom = (base: MapView, nextZoom: number, clientX: number, clientY: number) => {
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const next = zoomAboutPoint(base, nextZoom, aspectRef.current, { width: rect.width, height: rect.height }, { x: clientX - rect.left, y: clientY - rect.top });
      viewRef.current = next;
      setZoom(next.zoom);
      setPan(next.pan);
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      applyZoom(viewRef.current, viewRef.current.zoom * wheelZoomFactor(event), event.clientX, event.clientY);
    };

    let gestureStart: MapView | null = null;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gestureStart = viewRef.current;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const gesture = event as SafariGestureEvent;
      if (!gestureStart || typeof gesture.scale !== 'number') return;
      const rect = svg.getBoundingClientRect();
      applyZoom(gestureStart, gestureStart.zoom * gesture.scale, gesture.clientX ?? rect.left + rect.width / 2, gesture.clientY ?? rect.top + rect.height / 2);
    };
    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      gestureStart = null;
    };

    svg.addEventListener('wheel', onWheel, { passive: false });
    svg.addEventListener('gesturestart', onGestureStart);
    svg.addEventListener('gesturechange', onGestureChange);
    svg.addEventListener('gestureend', onGestureEnd);
    return () => {
      svg.removeEventListener('wheel', onWheel);
      svg.removeEventListener('gesturestart', onGestureStart);
      svg.removeEventListener('gesturechange', onGestureChange);
      svg.removeEventListener('gestureend', onGestureEnd);
    };
  }, []);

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

  const handlePointerUp = (event: PointerEvent<SVGSVGElement>) => {
    const press = dragRef.current;
    dragRef.current = null;
    // A left press that began on empty space and barely moved is a click there, not a pan.
    if (
      press
      && event.type === 'pointerup'
      && event.button === 0
      && Math.hypot(event.clientX - press.startX, event.clientY - press.startY) <= 6
    ) {
      onClickEmptySpace?.();
    }
  };

  const resetCamera = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Zooms and pans so every drawn item is in the pane, so a map of any spread can be taken in without guessing where its edge is.
  const viewAll = () => {
    const fitted = fitMapView(scene.nodes, aspect);
    setZoom(fitted.zoom);
    setPan(fitted.pan);
  };

  // Match the container's live aspect ratio around a 760-unit base vertical world span so stretching the window reveals more canvas naturally.
  const box = mapViewBox({ zoom, pan }, aspect);
  const viewHeight = box.height;
  const viewWidth = box.width;
  const viewBox = `${box.x.toFixed(1)} ${box.y.toFixed(1)} ${box.width.toFixed(1)} ${box.height.toFixed(1)}`;

  return (
    <div ref={wrapRef} className="constellation-canvas-wrap">
      <div className="constellation-zoom-controls" role="group" aria-label="Map zoom controls">
        {detailControls}
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle"
          aria-label="Zoom out"
          onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Number((z / 1.2).toFixed(4))))}
        >
          −
        </button>
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle"
          aria-label="Zoom in"
          onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z * 1.2).toFixed(4))))}
        >
          +
        </button>
        {linksToggle}
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle"
          title="Fit every drawn item in the pane"
          onClick={viewAll}
        >
          View all
        </button>
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle"
          onClick={resetCamera}
        >
          Reset
        </button>
      </div>

      <svg
        ref={svgRef}
        className="constellation-svg"
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Interactive work constellation map"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <defs>
          {/* Fixed per-type sphere gradients; render-rule gradients below stay theme-aware. */}
          {typeGradients.map(({ id, color }) => (
            <radialGradient key={id} id={id} cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor={`color-mix(in srgb, ${color} 72%, white)`} />
              <stop offset="100%" stopColor={color} />
            </radialGradient>
          ))}
          {/* Lower-saturation sphere for checklist steps that do not need the user, so only items that need attention carry full color and a ring. */}
          {typeGradients.map(({ id, color }) => (
            <radialGradient key={`${id}-idle`} id={`${id}-idle`} cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor={`color-mix(in srgb, ${idleStepColor(color)} 72%, white)`} />
              <stop offset="100%" stopColor={idleStepColor(color)} />
            </radialGradient>
          ))}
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
          {/* The lens laid over whatever is embedded in an orb. White and black here are light and shade on glass, not theme colors. */}
          <radialGradient id={CONSTELLATION_GLASS_GRADIENT_ID} cx="38%" cy="30%" r="78%">
            <stop offset="0%" stopColor="white" stopOpacity="0.32" />
            <stop offset="40%" stopColor="white" stopOpacity="0.06" />
            <stop offset="76%" stopColor="black" stopOpacity="0" />
            <stop offset="100%" stopColor="black" stopOpacity="0.24" />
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
              <g transform={`translate(0, ${-ring.radius}) scale(${labelScale})`}>
                <rect
                  x={-pillW / 2}
                  y={-11}
                  width={pillW}
                  height={18}
                  rx={9}
                  className="constellation-orbit-pill"
                />
                <text
                  x={0}
                  y={1.5}
                  textAnchor="middle"
                  className="constellation-orbit-label"
                >
                  {ring.label}
                </text>
              </g>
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
                <g transform={`translate(${labelX.toFixed(1)}, ${labelY.toFixed(1)}) scale(${labelScale})`}>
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
          const showLabel = visibleLabelIds.has(node.id);
          const { shortName, subLabel, pillWidth } = labelText(node);
          const bodyPaint = node.renderStyle?.color
            ? `url(#constellation-grad-rule-${node.renderStyle.color})`
            : `url(#${typeGradientId(node.entityType)}${node.form === 'step' ? '-idle' : ''})`;
          const bodyFilter = node.isFocal || isSelected || (node.renderStyle && node.renderStyle.glow !== 'none')
            ? 'url(#constellation-focal-glow)'
            : undefined;
          const squareHalf = Math.max(4, node.radius * 0.86);
          const isRunning = isRunningAgentTask(node);
          // A paused task wears the running ring and glow in gray.
          const isPaused = isPausedAgentTask(node);
          const isActiveRing = isRunning || isPaused;
          // An open question whose answer is staged but not sent wears a green ring instead of the amber needs-you ring.
          const isAnswerStaged = nodeStateRing(node) === 'staged';
          const showHalo = Boolean(
            node.pendingAgentAction || isActiveRing || entityNeedsAnswer(node) || isSelected || isConnectSource
            || (node.renderStyle && node.renderStyle.glow !== 'none'),
          );

          return (
            <g
              key={node.id}
              data-constellation-node="true"
              transform={`translate(${node.x.toFixed(1)}, ${node.y.toFixed(1)})`}
              className={`constellation-node constellation-node--${node.tone}${node.isFinished ? ' is-finished' : ''}${node.isFocal ? ' is-focal' : ''}${isSelected ? ' is-selected' : ''}${isConnectSource ? ' is-connect-source' : ''}${highlighted ? '' : ' is-dimmed'}`}
              tabIndex={0}
              role="button"
              aria-label={`${node.displayName} (${subLabel})${node.decisionStaged ? ', answer staged' : ''}${node.nextFollowUpMs != null ? ', follow-up check scheduled' : ''}${node.unread ? ', unread update' : ''}`}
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
              onContextMenu={(event) => {
                if (!onNodeContextMenu) return;
                event.preventDefault();
                event.stopPropagation();
                onNodeContextMenu(node, { clientX: event.clientX, clientY: event.clientY });
              }}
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
              {/* A running agent task glows the purple of its status bubble. Always mounted on tasks, so the glow fades when the run ends instead of popping. */}
              {node.entityType === 'agent_task' && (
                <circle
                  cx={0}
                  cy={0}
                  r={node.radius + 11}
                  className={`constellation-node__running-glow${isActiveRing ? ' is-running' : ''}${isPaused ? ' is-paused' : ''}`}
                />
              )}
              {/* Always mounted, so the ring fades out when an item stops needing you instead of popping. */}
              <circle
                cx={0}
                cy={0}
                r={node.radius + (node.renderStyle && node.renderStyle.glow !== 'none' ? 7 : node.pendingAgentAction ? 6 : 5)}
                className={`constellation-node__halo${showHalo ? '' : ' is-hidden'}${
                  node.renderStyle?.color
                    ? ` constellation-node__halo--${node.renderStyle.color}`
                    : (isRunning ? ' constellation-node__halo--running' : (isPaused ? ' constellation-node__halo--paused' : (node.pendingAgentAction ? ' constellation-node__halo--submitted' : (isAnswerStaged ? ' constellation-node__halo--staged' : ''))))
                }${
                  showHalo && (node.renderStyle?.glow === 'pulse' || ((node.pendingAgentAction || isActiveRing) && (!node.renderStyle || node.renderStyle.glow === 'none')))
                    ? ' is-pulsing'
                    : ''
                }`}
              />
              {node.form === 'todo' ? (
                <>
                  <rect
                    x={-squareHalf}
                    y={-squareHalf}
                    width={squareHalf * 2}
                    height={squareHalf * 2}
                    rx={squareHalf * 0.34}
                    fill={bodyPaint}
                    fillOpacity={node.renderStyle?.opacity ?? 1}
                    filter={bodyFilter}
                    className="constellation-node__body"
                  />
                  <rect
                    x={-squareHalf + 2}
                    y={-squareHalf + 2}
                    width={Math.max(2, squareHalf * 2 - 4)}
                    height={Math.max(2, squareHalf * 2 - 4)}
                    rx={Math.max(1, squareHalf * 0.34 - 2)}
                    className="constellation-node__rim"
                  />
                </>
              ) : (
                <>
                  <circle
                    cx={0}
                    cy={0}
                    r={node.radius}
                    fill={bodyPaint}
                    fillOpacity={node.renderStyle?.opacity ?? 1}
                    filter={bodyFilter}
                    className="constellation-node__body"
                  />
                  <circle
                    cx={0}
                    cy={0}
                    r={Math.max(2, node.radius - 2)}
                    className="constellation-node__rim"
                  />
                </>
              )}
              {/* A task paused on the user wears a yellow core with an exclamation mark, the orange "!" the task list shows beside it. Always mounted on tasks, so it fades in and out instead of popping. */}
              {node.entityType === 'agent_task' && (
                <g
                  className={`constellation-node__core${taskAwaitsUser(node) ? ' is-active' : ''}`}
                  aria-hidden="true"
                  pointerEvents="none"
                >
                  <circle cx={0} cy={0} r={Math.max(4, node.radius * 0.42)} className="constellation-node__core-disk" />
                  {node.radius * 0.42 >= 6 && (
                    <text
                      x={0}
                      y={Math.max(4, node.radius * 0.42) * 0.38}
                      textAnchor="middle"
                      fontSize={Math.max(4, node.radius * 0.42) * 1.2}
                      className="constellation-node__core-mark"
                    >
                      !
                    </text>
                  )}
                </g>
              )}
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
              {/* A green dot marks an item whose answer is staged but not sent. It sits in the center, and moves to the upper right when the effort number takes the center. */}
              {node.decisionStaged && (
                <circle
                  cx={node.effortNum !== null && node.effortNum > 0 ? node.radius * 0.66 : 0}
                  cy={node.effortNum !== null && node.effortNum > 0 ? -node.radius * 0.66 : 0}
                  r={Math.max(3.5, node.radius * 0.3)}
                  className="constellation-node__staged-dot"
                />
              )}
              {/* A clock and countdown mark a task whose follow-up check is scheduled. */}
              {node.nextFollowUpMs != null && (
                <ConstellationFollowUpBadge dueMs={node.nextFollowUpMs} radius={node.radius} />
              )}
              {/* Glass over everything embedded above, so those marks sit inside the orb instead of on its surface. */}
              <ConstellationNodeGlass
                radius={node.radius}
                square={node.form === 'todo'}
                active={taskAwaitsUser(node) || (node.effortNum !== null && node.effortNum > 0) || node.decisionStaged === true || node.nextFollowUpMs != null}
              />
              {/* A blue dot on the surface, outside the glass, marks an agent task with an update not yet viewed. */}
              {node.unread && (
                <circle
                  cx={-node.radius * 0.72}
                  cy={-node.radius * 0.72}
                  r={Math.max(3.5, node.radius * 0.26)}
                  className="constellation-node__unread-dot"
                  data-testid="constellation-node-unread-dot"
                />
              )}
              {showLabel && (
                <g transform={`translate(0, ${(node.radius + 8 / screenScale).toFixed(2)}) scale(${labelScale})`}>
                  <rect
                    x={-pillWidth / 2}
                    y={0}
                    width={pillWidth}
                    height={LABEL_HEIGHT_PX}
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
      <ConstellationLegend nodes={scene.nodes} dynamicItems={scene.dynamicLegendItems} />
    </div>
  );
}
