import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { TrackballControls } from 'three/examples/jsm/controls/TrackballControls.js';
import {
  getSpotlightSets,
  type ConstellationNode,
  type ConstellationScene,
} from './constellationScene';
import type { ConstellationContextPoint } from './constellationTypes';
import ConstellationLegend from './ConstellationLegend';
import { createConstellationGeometrySet, createSoftGlowTexture } from './constellation3dGeometry';
import { createConstellationLabelLayer } from './constellation3dLabels';
import { createConstellationBackdrop } from './constellation3dBackdrop';
import { BLOOM_LAYER, createConstellationBloom } from './constellation3dBloom';
import { applyDepthFade, createDepthFadeUniforms, setDepthFadeBackground, updateDepthFadeFocus } from './constellation3dDepthFade';
import { createHoverIntent, HOVER_CHECK_INTERVAL_MS } from './constellation3dHoverIntent';
import { loadBloomEnabled, saveBloomEnabled } from './constellationBloomPref';
import { createConstellationLines } from './constellation3dLines';
import { orbSurfaceDistance } from './constellation3dSurface';
import { createContextMenuGate, createDeferredSelect } from './constellation3dPointerGestures';
import { createConstellationOrbit } from './constellation3dOrbit';
import { fitCameraToPoints } from './constellation3dFit';
import { pointerAnchorOnTargetPlane, zoomTowardAnchor } from './constellation3dZoom';
import { wheelZoomFactor } from './constellationViewport';
import {
  applyNodeThemeColors,
  computeOrbVisuals,
  createNodeMeshEntry,
  beginNodeMeshExit,
  disposeNodeMeshEntry,
  readConstellationPalette,
  spriteBlendingFor,
  stepNodeMeshEntry,
  updateNodeMeshEntry,
  type NodeMeshEntry,
  type NodeMeshResources,
} from './constellation3dVisuals';

export interface Constellation3dCanvasProps {
  scene: ConstellationScene;
  /** Show less and show more, with the count they change. Shown before zoom. */
  detailControls?: ReactNode;
  /** The links toggle. Shown beside reset. */
  linksToggle?: ReactNode;
  /** Explicit user layout signature (`mode::userFocalId::epoch`). The orbit rings rebuild only when this changes; nodes glide to wherever each new layout puts them. */
  layoutSignature?: string;
  selectedNodeId: string | null;
  connectSourceId: string | null;
  onSelectNode: (node: ConstellationNode) => void;
  onFocusNode: (node: ConstellationNode) => void;
  onConnectTarget: (target: ConstellationNode) => void;
  /** A single click on empty space, which is not a drag to turn the view. */
  onClickEmptySpace?: () => void;
  onWebGLFallback: (reason: string) => void;
  /** A right-click on an item. Right-clicking empty space does nothing. */
  onNodeContextMenu?: (node: ConstellationNode, point: ConstellationContextPoint) => void;
}

/** Layout pixels to scene units, matching the layouts. */
const NODE_SCENE_UNITS_PER_PX = 0.045;
/** Room around each sphere, in scene units, for its glow and label when fitting the view to every item. */
const VIEW_ALL_NODE_PADDING = 0.9;

interface EngineController {
  reconcileScene: (nextScene: ConstellationScene, nextLabelNodes: ConstellationNode[], nextLayoutSig: string) => void;
  applyHighlight: (selectedId: string | null, hoveredId: string | null, connectId: string | null) => void;
  resetCamera: () => void;
  viewAll: () => void;
  scheduleRender: () => void;
  /** Turns the bloom on or off and redraws. */
  setBloomEnabled: (enabled: boolean) => void;
}

function currentPixelRatio(): number {
  return Math.min(window.devicePixelRatio || 1, 2);
}

export default function Constellation3dCanvas({
  scene,
  detailControls,
  linksToggle,
  layoutSignature,
  selectedNodeId,
  connectSourceId,
  onSelectNode,
  onFocusNode,
  onConnectTarget,
  onClickEmptySpace,
  onWebGLFallback,
  onNodeContextMenu,
}: Constellation3dCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const labelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  const engineRef = useRef<EngineController | null>(null);
  const [bloomOn, setBloomOn] = useState(loadBloomEnabled);
  const bloomEnabledRef = useRef(bloomOn);
  bloomEnabledRef.current = bloomOn;

  const callbacksRef = useRef({
    onSelectNode,
    onFocusNode,
    onConnectTarget,
    onClickEmptySpace,
    onWebGLFallback,
    onNodeContextMenu,
    connectSourceId,
    selectedNodeId,
  });
  callbacksRef.current = {
    onSelectNode,
    onFocusNode,
    onConnectTarget,
    onClickEmptySpace,
    onWebGLFallback,
    onNodeContextMenu,
    connectSourceId,
    selectedNodeId,
  };

  // Pre-select up to 48 highest-priority label candidates once per scene (never triggers React state updates during orbit).
  const labelNodes = useMemo(() => {
    const sorted = [...scene.nodes].sort((a, b) => {
      if (a.isFocal !== b.isFocal) return a.isFocal ? -1 : 1;
      if ((a.tone === 'hub') !== (b.tone === 'hub')) return a.tone === 'hub' ? -1 : 1;
      return b.degree - a.degree;
    });
    return sorted.slice(0, 48);
  }, [scene.nodes]);

  const effectiveLayoutSig = layoutSignature ?? `${scene.mode}::${scene.focalNodeId ?? ''}`;
  const initialSceneRef = useRef({ scene, labelNodes, effectiveLayoutSig });
  initialSceneRef.current = { scene, labelNodes, effectiveLayoutSig };

  // Mount-only persistent WebGL engine: renderer, camera, TrackballControls, and shared GPU resources survive every streamed data update without teardown or camera reset.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch {
      callbacksRef.current.onWebGLFallback('WebGL2 is unavailable on this device; switched to 2D SVG.');
      return;
    }

    let viewportW = Math.max(container.clientWidth, 320);
    let viewportH = Math.max(container.clientHeight, 260);
    let pixelRatio = currentPixelRatio();
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(viewportW, viewportH, false);
    renderer.domElement.className = 'constellation-3d-canvas';
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      callbacksRef.current.onWebGLFallback('WebGL graphics context was interrupted; switched to 2D SVG.');
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

    const colorProbe = document.createElement('span');
    colorProbe.style.cssText = 'position:absolute;left:-9999px;width:0;height:0;pointer-events:none;';
    container.appendChild(colorProbe);

    let palette = readConstellationPalette(colorProbe);
    renderer.setClearColor(palette.bgColor, 1);

    const prefersReducedMotion =
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const labels = createConstellationLabelLayer(labelCanvasRef.current, prefersReducedMotion);
    labels.syncSize(viewportW, viewportH, pixelRatio);

    const threeScene = new THREE.Scene();
    // The vignette background and the dust the camera moves against; both are recolored with the theme.
    const backdrop = createConstellationBackdrop(threeScene, palette);
    const camera = new THREE.PerspectiveCamera(42, viewportW / viewportH, 0.5, 20000);
    const defaultCameraPos = new THREE.Vector3(0, 13, 27);
    const defaultTarget = new THREE.Vector3(0, 0, 0);
    const defaultCameraUp = new THREE.Vector3(0, 1, 0);
    camera.position.copy(defaultCameraPos);
    camera.up.copy(defaultCameraUp);

    // TrackballControls handles pan only; rotation comes from the orbit controller and zoom from the pointer-anchored handlers below, because the built-in zoom always dollies toward the view center.
    const controls = new TrackballControls(camera, renderer.domElement);
    controls.noRotate = true;
    controls.noZoom = true;
    controls.staticMoving = false;
    controls.dynamicDampingFactor = 0.14;
    controls.zoomSpeed = 0.9;
    controls.panSpeed = 0.75;
    controls.minDistance = 7;
    // No zoom-out cap: a map of any spread must fit in the pane. The camera's far plane below stays well beyond any distance the user can reach in practice.
    controls.maxDistance = Infinity;
    controls.target.copy(defaultTarget);
    controls.handleResize();

    const geometry = createConstellationGeometrySet();
    const glowTexture = createSoftGlowTexture();
    // Things farther from the camera than the point it orbits fade toward the background; one set of values reaches every orb, edge, glow and halo.
    const depthFade = createDepthFadeUniforms();
    setDepthFadeBackground(depthFade, palette.bgColor);
    const meshResources: NodeMeshResources = { threeScene, camera, geometry, glowTexture, depthFade };
    // The bloom is drawn over the finished frame, from only what glows (glow sprites, halos and edges).
    const bloom = createConstellationBloom();
    let bloomEnabled = bloomEnabledRef.current;
    const visualsFor = (node: ConstellationNode) =>
      computeOrbVisuals(node, palette, { hasGlowTexture: Boolean(glowTexture), prefersReducedMotion });

    let selectionGlow: THREE.Sprite | null = null;
    if (glowTexture) {
      const selGlowMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: palette.primaryColor,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: spriteBlendingFor(palette),
      });
      applyDepthFade(selGlowMat, depthFade);
      selectionGlow = new THREE.Sprite(selGlowMat);
      selectionGlow.layers.enable(BLOOM_LAYER);
      selectionGlow.visible = false;
      threeScene.add(selectionGlow);
    }

    const lines = createConstellationLines(threeScene, palette, depthFade);
    const nodeMeshes = new Map<string, NodeMeshEntry>();
    const positionOf = (nodeId: string) => nodeMeshes.get(nodeId)?.mesh.position;
    // Each edge end leans toward the settled color of the orb it meets, so edges read as gradients between the two items they join.
    lines.setNodeColorSource((nodeId) => nodeMeshes.get(nodeId)?.targetBaseColor);
    // Edges meet each orb exactly where its drawn surface is along the line to the item it joins: its current scale (so a selected or hovered orb that has grown, or one still easing in, keeps its edges on its surface) and its shape (a sphere or a rounded cube).
    const surfaceDistanceOf = (nodeId: string, dirX: number, dirY: number, dirZ: number) => {
      const entry = nodeMeshes.get(nodeId);
      return entry ? orbSurfaceDistance(entry.node.form, entry.mesh.scale.x, dirX, dirY, dirZ) : 0;
    };
    lines.setNodeRadiusSource(surfaceDistanceOf);
    let pickableMeshes: THREE.Mesh[] = [];
    const refreshPickableMeshes = () => {
      pickableMeshes = [];
      for (const entry of nodeMeshes.values()) {
        if (!entry.exiting) pickableMeshes.push(entry.mesh);
      }
    };
    let currentScene: ConstellationScene = initialSceneRef.current.scene;
    let currentLabelNodes: ConstellationNode[] = initialSceneRef.current.labelNodes;
    let lastLayoutSignature: string | null = null;
    let hasMountedInitialScene = false;
    let nextPhaseIdx = 0;

    let flyToCamPos: THREE.Vector3 | null = null;
    let flyToTarget: THREE.Vector3 | null = null;
    let flyToUp: THREE.Vector3 | null = null;
    let isPointerDragging = false;
    let rafId = 0;
    let idleShimmerTimer: number | null = null;
    let animNeedsFrame = false;
    let labelsDirty = true;
    const prevCamPos = camera.position.clone();
    const prevTarget = controls.target.clone();
    const prevCamUp = camera.up.clone();

    const orbit = createConstellationOrbit({
      camera,
      target: controls.target,
      prefersReducedMotion,
      getViewportMinSide: () => Math.min(viewportW, viewportH),
      onMotion: () => scheduleRender(),
    });

    const applyHighlight = (selectedId: string | null, hoveredId: string | null, connectId: string | null) => {
      const focusId = hoveredId ?? selectedId;
      const spotlight = getSpotlightSets(currentScene, focusId);

      for (const [id, entry] of nodeMeshes) {
        if (entry.exiting) continue;
        const isHighlighted = !spotlight || spotlight.nodeIds.has(id);
        const isSelected = id === selectedId || id === connectId;
        const isHovered = id === hoveredId;

        entry.targetOpacity = isHighlighted ? entry.baseOpacity : Math.min(entry.baseOpacity, 0.24);
        entry.targetHighlightBoost = isSelected ? 1.0 : isHovered ? 0.72 : 0;
        const scaleMult = isSelected ? 1.16 : isHovered ? 1.1 : 1;
        entry.targetScale = entry.baseScale * scaleMult;
      }

      animNeedsFrame = true;
      labelsDirty = true;
      lines.setSpotlight(
        spotlight ? currentScene.edges.filter((edge) => spotlight.edgeIds.has(edge.id)) : null,
        positionOf,
      );

      if (selectionGlow) {
        const anchorId = hoveredId ?? selectedId ?? connectId;
        const anchorEntry = anchorId ? nodeMeshes.get(anchorId) : null;
        if (anchorEntry) {
          selectionGlow.position.copy(anchorEntry.mesh.position);
          selectionGlow.scale.setScalar(anchorEntry.baseScale * 4.2);
          selectionGlow.visible = true;
        } else {
          selectionGlow.visible = false;
        }
      }
    };

    const viewFrustum = new THREE.Frustum();
    const viewProjection = new THREE.Matrix4();
    let lastTickMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const renderLoop = () => {
      rafId = 0;
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dtSec = Math.min(0.08, Math.max(0, (nowMs - lastTickMs) * 0.001));
      lastTickMs = nowMs;

      if (flyToCamPos && flyToTarget) {
        camera.position.lerp(flyToCamPos, 0.14);
        controls.target.lerp(flyToTarget, 0.14);
        if (flyToUp) {
          camera.up.lerp(flyToUp, 0.14).normalize();
        }
        const upDone = !flyToUp || camera.up.distanceTo(flyToUp) < 0.01;
        if (
          camera.position.distanceTo(flyToCamPos) < 0.04
          && controls.target.distanceTo(flyToTarget) < 0.04
          && upDone
        ) {
          camera.position.copy(flyToCamPos);
          controls.target.copy(flyToTarget);
          if (flyToUp) camera.up.copy(flyToUp);
          flyToCamPos = null;
          flyToTarget = null;
          flyToUp = null;
        }
      }

      if (!prefersReducedMotion) {
        camera.updateMatrixWorld();
        viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        viewFrustum.setFromProjectionMatrix(viewProjection);
      }
      let anyNodeShimmering = false;

      let stillFading = false;
      let anyNodeMoved = false;
      const fadeRate = prefersReducedMotion ? 1 : (1 - Math.exp(-12 * Math.max(dtSec, 0.016)));
      const posEase = prefersReducedMotion ? 1 : (1 - Math.exp(-8.5 * Math.max(dtSec, 0.016)));
      let anyNodeExited = false;
      for (const [id, entry] of nodeMeshes) {
        const isAnimated = !prefersReducedMotion && entry.mesh.visible && viewFrustum.intersectsObject(entry.mesh);
        if (isAnimated) anyNodeShimmering = true;
        const step = stepNodeMeshEntry(entry, { dtSec, fadeRate, posEase, isAnimated });
        if (step.exited) {
          disposeNodeMeshEntry(entry, threeScene);
          nodeMeshes.delete(id);
          anyNodeExited = true;
          continue;
        }
        if (step.moved) anyNodeMoved = true;
        if (step.animating) stillFading = true;
      }
      if (anyNodeExited) refreshPickableMeshes();
      if (lines.stepOpacity(fadeRate)) stillFading = true;
      animNeedsFrame = stillFading;

      if (anyNodeMoved) {
        lines.syncPositions(positionOf);
        if (selectionGlow && selectionGlow.visible) {
          const anchorId = hoveredIdRef.current ?? callbacksRef.current.selectedNodeId ?? callbacksRef.current.connectSourceId;
          const anchorEntry = anchorId ? nodeMeshes.get(anchorId) : null;
          if (anchorEntry) selectionGlow.position.copy(anchorEntry.mesh.position);
        }
        labelsDirty = true;
      }

      const orbitActive = orbit.advance(dtSec);

      controls.update();
      updateDepthFadeFocus(depthFade, camera, controls.target);

      const camDelta =
        camera.position.distanceToSquared(prevCamPos)
        + controls.target.distanceToSquared(prevTarget)
        + camera.up.distanceToSquared(prevCamUp);
      if (camDelta > 1e-6) {
        for (const entry of nodeMeshes.values()) {
          entry.warningHalo?.lookAt(camera.position);
        }
        labelsDirty = true;
      }

      geometry.syncRoundDetail(nodeMeshes.values(), renderer, camera);
      renderer.render(threeScene, camera);
      // On a light canvas the bloom tints the frame with the glow's color, since light added to a pale background would not show.
      if (bloomEnabled) bloom.render(renderer, threeScene, camera, palette.isLightTheme);

      let labelsStillFading = false;
      if (labelsDirty) {
        labelsStillFading = labels.render({
          nodes: currentLabelNodes,
          camera,
          viewportW,
          viewportH,
          selectedId: callbacksRef.current.selectedNodeId,
          hoveredId: hoveredIdRef.current,
          dtSec,
          palette,
          objectFor: (nodeId) => nodeMeshes.get(nodeId)?.mesh,
          depthFade,
        });
        labelsDirty = labelsStillFading;
      }

      prevCamPos.copy(camera.position);
      prevTarget.copy(controls.target);
      prevCamUp.copy(camera.up);

      const pageVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
      if (!pageVisible) return;
      // controls.update() dispatches 'change' -> scheduleRender() during this pass; requesting again here would fork a second loop every frame.
      if (rafId) return;

      if (isPointerDragging || orbitActive || flyToCamPos !== null || animNeedsFrame || camDelta > 1e-6 || labelsStillFading) {
        rafId = requestAnimationFrame(renderLoop);
      } else if (anyNodeShimmering && idleShimmerTimer === null) {
        idleShimmerTimer = window.setTimeout(() => {
          idleShimmerTimer = null;
          scheduleRender();
        }, 42);
      }
    };

    const scheduleRender = () => {
      if (idleShimmerTimer !== null) {
        window.clearTimeout(idleShimmerTimer);
        idleShimmerTimer = null;
      }
      if (!rafId) {
        rafId = requestAnimationFrame(renderLoop);
      }
    };

    // A scheduled follow-up's countdown changes every second, so the labels are redrawn once a second while any task on the map has one. Nothing else forces a frame while the map is idle.
    const followUpCountdownTimer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!currentLabelNodes.some((node) => node.nextFollowUpMs != null)) return;
      labelsDirty = true;
      scheduleRender();
    }, 1000);

    const reconcileScene = (
      nextScene: ConstellationScene,
      nextLabelNodes: ConstellationNode[],
      nextLayoutSig: string,
    ) => {
      const isLayoutSwitch = lastLayoutSignature !== null && lastLayoutSignature !== nextLayoutSig;
      lastLayoutSignature = nextLayoutSig;
      currentScene = nextScene;
      currentLabelNodes = nextLabelNodes;
      labels.rebuildMetrics(currentLabelNodes, palette);

      // Rebuild orbital rings only on mount or explicit layout/focal switch.
      lines.syncRings(nextScene.rings, palette, isLayoutSwitch);

      // Diff nodes in place: remove only departed nodes, glide existing nodes to wherever the layout now puts them (a stable layout moves them only as far as the data changed them), add only newly matching nodes.
      // Departed nodes fade and shrink out first; the render loop disposes them once they are gone.
      const animateChanges = hasMountedInitialScene && !prefersReducedMotion;
      const nextNodeIds = new Set(nextScene.nodes.map((n) => n.id));
      for (const [id, entry] of nodeMeshes) {
        if (nextNodeIds.has(id)) continue;
        labels.forget(id);
        if (animateChanges) {
          if (!entry.exiting) beginNodeMeshExit(entry);
        } else {
          disposeNodeMeshEntry(entry, threeScene);
          nodeMeshes.delete(id);
        }
      }

      for (const node of nextScene.nodes) {
        const v = visualsFor(node);
        const existing = nodeMeshes.get(node.id);
        if (existing) {
          // Existing spheres glide to their new position instead of snapping. The layout starts from the previous positions, so a data update moves a sphere only as far as the data changed it, and a layout switch moves everything.
          updateNodeMeshEntry(existing, node, v, palette, meshResources, {
            relocate: true,
            snap: prefersReducedMotion,
          });
          continue;
        }
        const phaseOffset = ((nextPhaseIdx++) * 1.37) % (Math.PI * 2);
        nodeMeshes.set(
          node.id,
          createNodeMeshEntry(node, v, palette, meshResources, {
            animateEntrance: hasMountedInitialScene && !prefersReducedMotion,
            phaseOffset,
          }),
        );
      }

      hasMountedInitialScene = true;
      refreshPickableMeshes();

      // Rebuild batched edge segments anchored strictly to every node's live mesh position.
      lines.rebuildEdges(nextScene.edges, positionOf, palette, animateChanges);

      if (hoveredIdRef.current && !nextNodeIds.has(hoveredIdRef.current)) {
        hoveredIdRef.current = null;
      }
      applyHighlight(callbacksRef.current.selectedNodeId, hoveredIdRef.current, callbacksRef.current.connectSourceId);
      labelsDirty = true;
      scheduleRender();
    };

    const resetCamera = () => {
      orbit.stop();
      flyToCamPos = defaultCameraPos.clone();
      flyToTarget = defaultTarget.clone();
      flyToUp = defaultCameraUp.clone();
      scheduleRender();
    };

    // Flies out (or in) along the current line of sight until every drawn item is in the pane, so a map of any spread can be taken in without guessing where its edge is.
    const viewAll = () => {
      const fit = fitCameraToPoints(
        currentScene.nodes.map((node) => ({ x: node.x3d, y: node.y3d, z: node.z3d, radius: node.radius * NODE_SCENE_UNITS_PER_PX + VIEW_ALL_NODE_PADDING })),
        camera.fov,
        camera.aspect,
      );
      if (!fit) return;
      orbit.stop();
      const direction = camera.position.clone().sub(controls.target);
      if (direction.lengthSq() < 1e-6) direction.copy(defaultCameraPos).sub(defaultTarget);
      direction.normalize();
      const center = new THREE.Vector3(fit.center.x, fit.center.y, fit.center.z);
      flyToTarget = center;
      flyToCamPos = center.clone().add(direction.multiplyScalar(Math.max(fit.distance, controls.minDistance)));
      flyToUp = null;
      scheduleRender();
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;
    let lastHoverCheckMs = 0;
    // The latest pointer move that arrived too soon after the last hit test, checked once the interval is up so the pointer's final resting place is never skipped.
    let trailingMove: PointerEvent | null = null;
    let trailingMoveTimer: number | null = null;

    const commitHover = (nextHoveredId: string | null) => {
      if (nextHoveredId === hoveredIdRef.current) return;
      hoveredIdRef.current = nextHoveredId;
      applyHighlight(callbacksRef.current.selectedNodeId, nextHoveredId, callbacksRef.current.connectSourceId);
      scheduleRender();
    };

    const hoverIntent = createHoverIntent({
      committed: () => hoveredIdRef.current,
      commit: commitHover,
      isDragging: () => isPointerDragging,
    });

    const clearHoverTimer = () => {
      hoverIntent.cancel();
      if (trailingMoveTimer !== null) {
        window.clearTimeout(trailingMoveTimer);
        trailingMoveTimer = null;
      }
      trailingMove = null;
    };

    const pickNode = (event: MouseEvent): ConstellationNode | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickableMeshes, false);
      const nodeId = hits[0]?.object?.userData?.nodeId as string | undefined;
      return nodeId ? (nodeMeshes.get(nodeId)?.node ?? null) : null;
    };

    const cancelFlyTo = () => {
      flyToCamPos = null;
      flyToTarget = null;
      flyToUp = null;
    };

    const travelFromPress = (event: MouseEvent) =>
      pointerDownPos ? Math.hypot(event.clientX - pointerDownPos.x, event.clientY - pointerDownPos.y) : 0;
    const contextMenuGate = createContextMenuGate<ConstellationNode>((node, point) => {
      callbacksRef.current.onNodeContextMenu?.(node, point);
    });
    const deferredSelect = createDeferredSelect<ConstellationNode>((node) => callbacksRef.current.onSelectNode(node));

    const handlePointerDown = (event: PointerEvent) => {
      controls.handleResize();
      contextMenuGate.pressStarted();
      pointerDownPos = { x: event.clientX, y: event.clientY };
      isPointerDragging = true;
      clearHoverTimer();
      hoverIntent.pressed();
      cancelFlyTo();
      orbit.beginDrag(event);
      scheduleRender();
    };
    const zoomAnchor = new THREE.Vector3();
    // Zooms by `factor` (above 1 zooms in) about the point under the pointer, so that point stays under the pointer.
    const zoomAboutPointer = (factor: number, clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
      const anchor =
        pointerAnchorOnTargetPlane(camera, controls.target, ndcX, ndcY, zoomAnchor) ?? controls.target;
      cancelFlyTo();
      zoomTowardAnchor(camera.position, controls.target, anchor, factor, controls.minDistance, controls.maxDistance);
      camera.lookAt(controls.target);
      camera.updateMatrixWorld();
      controls.update();
      labelsDirty = true;
      scheduleRender();
    };
    // Chromium reports a trackpad pinch as a wheel event with ctrlKey set; the page must cancel it or the whole page zooms.
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomAboutPointer(wheelZoomFactor(event), event.clientX, event.clientY);
    };
    // Safari and WKWebView report a trackpad pinch as gesture events whose scale is relative to the start of the gesture.
    let lastGestureScale = 1;
    const handleGestureStart = (event: Event) => {
      event.preventDefault();
      lastGestureScale = 1;
    };
    const handleGestureChange = (event: Event) => {
      event.preventDefault();
      const gesture = event as Event & { scale: number; clientX: number; clientY: number };
      if (!(gesture.scale > 0) || !(lastGestureScale > 0)) return;
      zoomAboutPointer(gesture.scale / lastGestureScale, gesture.clientX, gesture.clientY);
      lastGestureScale = gesture.scale;
    };
    const handleGestureEnd = (event: Event) => {
      event.preventDefault();
    };
    const handlePointerUp = (event: PointerEvent) => {
      contextMenuGate.released(
        { clientX: event.clientX, clientY: event.clientY },
        event.type === 'pointercancel' ? Number.POSITIVE_INFINITY : travelFromPress(event),
      );
      isPointerDragging = false;
      // A drag leaves the hover where the press began; look under the pointer now rather than waiting for it to move again.
      if (event.type === 'pointerup') checkHover(event);
      scheduleRender();
    };
    const checkHover = (event: PointerEvent) => {
      lastHoverCheckMs = performance.now();
      const hit = pickNode(event);
      const nextHoveredId = hit?.id ?? null;
      renderer.domElement.style.cursor = nextHoveredId ? 'pointer' : 'grab';
      hoverIntent.observe(nextHoveredId);
    };
    const handlePointerMove = (event: PointerEvent) => {
      if (isPointerDragging) return;
      const wait = HOVER_CHECK_INTERVAL_MS - (performance.now() - lastHoverCheckMs);
      if (wait > 0) {
        trailingMove = event;
        if (trailingMoveTimer === null) {
          trailingMoveTimer = window.setTimeout(() => {
            trailingMoveTimer = null;
            const latest = trailingMove;
            trailingMove = null;
            if (latest && !isPointerDragging) checkHover(latest);
          }, wait);
        }
        return;
      }
      trailingMove = null;
      checkHover(event);
    };
    const handlePointerLeave = () => {
      clearHoverTimer();
      renderer.domElement.style.cursor = 'grab';
      hoverIntent.left();
    };
    const handleClick = (event: MouseEvent) => {
      if (pointerDownPos && Math.hypot(event.clientX - pointerDownPos.x, event.clientY - pointerDownPos.y) > 6) {
        return;
      }
      const hit = pickNode(event);
      if (!hit) {
        // Settles any select still waiting on a double-click, then lets the view react to the empty click.
        deferredSelect.clicked(null);
        callbacksRef.current.onClickEmptySpace?.();
        return;
      }
      const { connectSourceId: srcId } = callbacksRef.current;
      if (srcId && srcId !== hit.id) {
        deferredSelect.cancel();
        callbacksRef.current.onConnectTarget(hit);
      } else {
        // Held briefly so a fast double-click focuses the orb without the side panel opening first.
        deferredSelect.clicked(hit);
      }
    };
    const handleDblClick = (event: MouseEvent) => {
      deferredSelect.doubleClicked();
      const hit = pickNode(event);
      if (hit) callbacksRef.current.onFocusNode(hit);
    };

    const handleContextMenu = (event: MouseEvent) => {
      if (!callbacksRef.current.onNodeContextMenu) return;
      // The menu opens when the click is released, so a right-drag that starts on an orb still pans the view.
      const taken = contextMenuGate.contextMenuRequested(
        pickNode(event),
        { clientX: event.clientX, clientY: event.clientY },
        travelFromPress(event),
      );
      if (taken) event.preventDefault();
    };

    const handleControlsStart = () => {
      isPointerDragging = true;
      cancelFlyTo();
      scheduleRender();
    };
    const handleControlsChange = () => scheduleRender();
    const handleControlsEnd = () => {
      isPointerDragging = false;
      scheduleRender();
    };

    controls.addEventListener('start', handleControlsStart);
    controls.addEventListener('change', handleControlsChange);
    controls.addEventListener('end', handleControlsEnd);
    renderer.domElement.addEventListener('pointerdown', handlePointerDown, true);
    renderer.domElement.addEventListener('wheel', handleWheel, { passive: false });
    renderer.domElement.addEventListener('gesturestart', handleGestureStart);
    renderer.domElement.addEventListener('gesturechange', handleGestureChange);
    renderer.domElement.addEventListener('gestureend', handleGestureEnd);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
    renderer.domElement.addEventListener('click', handleClick);
    renderer.domElement.addEventListener('dblclick', handleDblClick);
    renderer.domElement.addEventListener('contextmenu', handleContextMenu);

    const syncThemeColors = () => {
      palette = readConstellationPalette(colorProbe);
      renderer.setClearColor(palette.bgColor, 1);
      labels.rebuildMetrics(currentLabelNodes, palette);
      lines.applyTheme(palette);
      backdrop.applyTheme(palette);
      setDepthFadeBackground(depthFade, palette.bgColor);
      if (selectionGlow) {
        const selMat = selectionGlow.material as THREE.SpriteMaterial;
        selMat.color.copy(palette.primaryColor);
        selMat.blending = spriteBlendingFor(palette);
        selMat.needsUpdate = true;
      }
      for (const entry of nodeMeshes.values()) {
        applyNodeThemeColors(entry, visualsFor(entry.node), palette);
      }
      // The orbs' target colors are new now, so the edge ends follow them.
      lines.refreshEdgeColors();
      labelsDirty = true;
      scheduleRender();
    };

    const themeObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(syncThemeColors) : null;
    themeObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-surface-finish'],
    });

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') scheduleRender();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Observations also arrive for sub-pixel layout shifts that leave the rounded size unchanged. `setSize` and `setPixelRatio` reassign the canvas size unconditionally, which discards and reallocates the WebGL drawing buffer, so only a real change may reach them.
    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const nextW = Math.max(container.clientWidth, 320);
      const nextH = Math.max(container.clientHeight, 260);
      const nextPixelRatio = currentPixelRatio();
      if (nextW === viewportW && nextH === viewportH && nextPixelRatio === pixelRatio) return;
      viewportW = nextW;
      viewportH = nextH;
      camera.aspect = viewportW / viewportH;
      camera.updateProjectionMatrix();
      pixelRatio = nextPixelRatio;
      labels.syncSize(viewportW, viewportH, pixelRatio);
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(viewportW, viewportH, false);
      controls.handleResize();
      labelsDirty = true;
      scheduleRender();
    });
    resizeObserver.observe(container);

    engineRef.current = {
      reconcileScene,
      applyHighlight,
      resetCamera,
      viewAll,
      scheduleRender,
      setBloomEnabled: (enabled) => {
        bloomEnabled = enabled;
        scheduleRender();
      },
    };

    reconcileScene(
      initialSceneRef.current.scene,
      initialSceneRef.current.labelNodes,
      initialSceneRef.current.effectiveLayoutSig,
    );

    return () => {
      clearHoverTimer();
      deferredSelect.cancel();
      window.clearInterval(followUpCountdownTimer);
      if (idleShimmerTimer !== null) window.clearTimeout(idleShimmerTimer);
      if (rafId) cancelAnimationFrame(rafId);
      themeObserver?.disconnect();
      resizeObserver.disconnect();
      orbit.dispose();
      controls.removeEventListener('start', handleControlsStart);
      controls.removeEventListener('change', handleControlsChange);
      controls.removeEventListener('end', handleControlsEnd);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown, true);
      renderer.domElement.removeEventListener('wheel', handleWheel);
      renderer.domElement.removeEventListener('gesturestart', handleGestureStart);
      renderer.domElement.removeEventListener('gesturechange', handleGestureChange);
      renderer.domElement.removeEventListener('gestureend', handleGestureEnd);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
      renderer.domElement.removeEventListener('click', handleClick);
      renderer.domElement.removeEventListener('dblclick', handleDblClick);
      renderer.domElement.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      for (const entry of nodeMeshes.values()) disposeNodeMeshEntry(entry, threeScene);
      nodeMeshes.clear();
      lines.dispose();
      backdrop.dispose();
      bloom.dispose();
      if (selectionGlow) (selectionGlow.material as THREE.SpriteMaterial).dispose();
      geometry.dispose();
      glowTexture?.dispose();
      colorProbe.remove();
      renderer.dispose();
      engineRef.current = null;
    };
  }, []);

  // Stream scene diffs into the live WebGL engine in place without ever tearing down the renderer or resetting the camera.
  useEffect(() => {
    engineRef.current?.reconcileScene(scene, labelNodes, effectiveLayoutSig);
  }, [scene, labelNodes, effectiveLayoutSig]);

  useEffect(() => {
    engineRef.current?.setBloomEnabled(bloomOn);
  }, [bloomOn]);

  // Lightweight in-place highlight update on selection/connect changes.
  useEffect(() => {
    engineRef.current?.applyHighlight(selectedNodeId, hoveredIdRef.current, connectSourceId);
    engineRef.current?.scheduleRender();
  }, [selectedNodeId, connectSourceId]);

  return (
    <div className="constellation-canvas-wrap constellation-canvas-wrap--3d">
      <div className="constellation-zoom-controls" role="group" aria-label="3D map controls">
        {detailControls}
        {linksToggle}
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle"
          title="Fit every drawn item in the pane"
          onClick={() => engineRef.current?.viewAll()}
        >
          View all
        </button>
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle"
          onClick={() => engineRef.current?.resetCamera()}
        >
          Reset view
        </button>
      </div>
      <div
        ref={containerRef}
        className="constellation-3d-mount"
        aria-label="3D interactive work constellation"
      />
      <canvas
        ref={labelCanvasRef}
        className="constellation-3d-label-canvas"
        aria-hidden="true"
      />
      <div className="constellation-3d-bottom-bar">
        <div className="constellation-3d-footer">
          <div className="constellation-3d-hint">
            Drag to rotate 360° · Scroll to zoom · Click to inspect · Double-click to focus
          </div>
          <button
            type="button"
            className="constellation-3d-bloom-toggle"
            aria-pressed={bloomOn}
            title="Bloom softly spreads the glow of items, links and rings: as light on dark themes, as a tint of their color on light ones. It costs extra drawing time."
            onClick={() => {
              const next = !bloomOn;
              setBloomOn(next);
              saveBloomEnabled(next);
            }}
          >
            {bloomOn ? 'Disable bloom' : 'Enable bloom'}
          </button>
        </div>
        <ConstellationLegend nodes={scene.nodes} dynamicItems={scene.dynamicLegendItems} />
      </div>
    </div>
  );
}
