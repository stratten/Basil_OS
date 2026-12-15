import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  getSpotlightSets,
  type ConstellationNode,
  type ConstellationScene,
} from './constellationScene';
import ConstellationLegend from './ConstellationLegend';
import {
  colorRelativeLuminance,
  computeWarmBaseWeight,
  createConstellationOrbMaterial,
} from './constellationOrbShader';
import type { GraphRenderColor } from './graphLensApi';

export interface Constellation3dCanvasProps {
  scene: ConstellationScene;
  /** Explicit user layout signature (`mode::userFocalId`). Existing nodes only relocate when this changes, never on streamed data updates. */
  layoutSignature?: string;
  selectedNodeId: string | null;
  connectSourceId: string | null;
  onSelectNode: (node: ConstellationNode) => void;
  onFocusNode: (node: ConstellationNode) => void;
  onConnectTarget: (target: ConstellationNode) => void;
  onWebGLFallback: (reason: string) => void;
}

const DEFAULT_TONE_HEX: Record<ConstellationNode['tone'], string> = {
  hub: '#4a7de0',
  attention: '#e59a24',
  active: '#6483b8',
  context: '#2ea89c',
  done: '#748299',
};

function truncateLabel(text: string, maxLen = 22): string {
  const clean = text.trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

function resolveThemeColor(probe: HTMLElement, cssExpr: string, fallback: string): THREE.Color {
  try {
    probe.style.color = '';
    probe.style.color = cssExpr;
    const computed = getComputedStyle(probe).color.trim();
    if (computed) return new THREE.Color(computed);
  } catch {
    // Fallback to safe theme hex
  }
  return new THREE.Color(fallback);
}

interface ResolvedConstellationPalette {
  isLightTheme: boolean;
  primaryColor: THREE.Color;
  secondaryColor: THREE.Color;
  warningColor: THREE.Color;
  processingAccent: THREE.Color;
  toneColors: Record<ConstellationNode['tone'], THREE.Color>;
  ruleColorMap: Record<GraphRenderColor, THREE.Color>;
}

function readConstellationPalette(probe: HTMLElement): ResolvedConstellationPalette {
  const bgColor = resolveThemeColor(probe, 'var(--background-primary)', '#0d1833');
  const isLightTheme = colorRelativeLuminance(bgColor) > 0.55;
  const primaryColor = resolveThemeColor(probe, 'var(--primary)', DEFAULT_TONE_HEX.hub);
  const secondaryColor = resolveThemeColor(probe, 'var(--secondary)', DEFAULT_TONE_HEX.active);
  const warningColor = resolveThemeColor(probe, 'var(--warning-base, var(--primary))', DEFAULT_TONE_HEX.attention);
  const dangerColor = resolveThemeColor(probe, 'var(--error-base)', '#e04848');
  const contextColor = resolveThemeColor(probe, 'var(--success-base, var(--secondary))', DEFAULT_TONE_HEX.context);
  const doneColor = resolveThemeColor(probe, 'var(--text-secondary)', DEFAULT_TONE_HEX.done);
  const processingAccent = resolveThemeColor(probe, 'var(--processing-accent, var(--primary))', '#8fb6ff');

  return {
    isLightTheme,
    primaryColor,
    secondaryColor,
    warningColor,
    processingAccent,
    toneColors: {
      hub: primaryColor.clone(),
      attention: warningColor.clone(),
      active: secondaryColor.clone().lerp(primaryColor, 0.28),
      context: contextColor.clone(),
      done: doneColor.clone(),
    },
    ruleColorMap: {
      danger: dangerColor,
      warning: warningColor,
      success: contextColor,
      primary: primaryColor,
      secondary: secondaryColor,
      muted: doneColor,
    },
  };
}

function createSoftGlowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
  grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.32)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

interface NodeMeshEntry {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  targetPosition: THREE.Vector3;
  baseScale: number;
  baseOpacity: number;
  targetOpacity: number;
  targetScale: number;
  targetHighlightBoost: number;
  glowSprite: THREE.Sprite | null;
  warningHalo: THREE.Mesh | null;
  baseGlowOpacity: number;
  pulseSpeed: number;
  phaseOffset: number;
  node: ConstellationNode;
}

interface EngineController {
  reconcileScene: (nextScene: ConstellationScene, nextLabelNodes: ConstellationNode[], nextLayoutSig: string) => void;
  applyHighlight: (selectedId: string | null, hoveredId: string | null, connectId: string | null) => void;
  resetCamera: () => void;
  scheduleRender: () => void;
}

export default function Constellation3dCanvas({
  scene,
  layoutSignature,
  selectedNodeId,
  connectSourceId,
  onSelectNode,
  onFocusNode,
  onConnectTarget,
  onWebGLFallback,
}: Constellation3dCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const labelElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const hoveredIdRef = useRef<string | null>(null);
  const engineRef = useRef<EngineController | null>(null);

  const callbacksRef = useRef({
    onSelectNode,
    onFocusNode,
    onConnectTarget,
    onWebGLFallback,
    connectSourceId,
    selectedNodeId,
  });
  callbacksRef.current = {
    onSelectNode,
    onFocusNode,
    onConnectTarget,
    onWebGLFallback,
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

  // Mount-only persistent WebGL engine: renderer, camera, OrbitControls, and shared GPU resources survive every streamed data update without teardown or camera reset.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      callbacksRef.current.onWebGLFallback('WebGL2 is unavailable on this device; switched to 2D SVG.');
      return;
    }

    let viewportW = Math.max(container.clientWidth, 320);
    let viewportH = Math.max(container.clientHeight, 260);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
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
    const prefersReducedMotion =
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const threeScene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, viewportW / viewportH, 0.1, 320);
    const defaultCameraPos = new THREE.Vector3(0, 13, 27);
    const defaultTarget = new THREE.Vector3(0, 0, 0);
    camera.position.copy(defaultCameraPos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.rotateSpeed = 0.78;
    controls.zoomSpeed = 0.88;
    controls.panSpeed = 0.75;
    controls.minDistance = 7;
    controls.maxDistance = 75;
    controls.target.copy(defaultTarget);

    const sphereGeoCache = new THREE.SphereGeometry(1, 48, 36);
    const glowTexture = createSoftGlowTexture();

    let selectionGlow: THREE.Sprite | null = null;
    if (glowTexture) {
      const selGlowMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: palette.primaryColor,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: palette.isLightTheme ? THREE.NormalBlending : THREE.AdditiveBlending,
      });
      selectionGlow = new THREE.Sprite(selGlowMat);
      selectionGlow.visible = false;
      threeScene.add(selectionGlow);
    }

    const spotlightGeo = new THREE.BufferGeometry();
    spotlightGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(0), 3));
    const spotlightMat = new THREE.LineBasicMaterial({
      color: palette.primaryColor,
      transparent: true,
      opacity: 0.92,
    });
    const spotlightLine = new THREE.LineSegments(spotlightGeo, spotlightMat);
    spotlightLine.visible = false;
    threeScene.add(spotlightLine);

    const nodeMeshes = new Map<string, NodeMeshEntry>();
    let pickableMeshes: THREE.Mesh[] = [];
    let ringLines: THREE.LineLoop[] = [];
    let activeEdgesLine: THREE.LineSegments | null = null;
    let activeEdgesMat: THREE.LineBasicMaterial | null = null;
    let activeEdgePairs: Array<[string, string]> = [];
    let suggestedEdgesLine: THREE.LineSegments | null = null;
    let suggestedEdgesMat: THREE.LineBasicMaterial | null = null;
    let suggestedEdgePairs: Array<[string, string]> = [];
    let spotlightEdgePairs: Array<[string, string]> = [];
    let currentScene: ConstellationScene = initialSceneRef.current.scene;
    let currentLabelNodes: ConstellationNode[] = initialSceneRef.current.labelNodes;
    let lastLayoutSignature: string | null = null;
    let hasMountedInitialScene = false;
    let nextPhaseIdx = 0;

    let flyToCamPos: THREE.Vector3 | null = null;
    let flyToTarget: THREE.Vector3 | null = null;
    let isPointerDragging = false;
    let rafId = 0;
    let idleShimmerTimer: number | null = null;
    let lastLabelProjectMs = 0;
    let targetActiveEdgeOpacity = 0.3;
    let targetSuggestedEdgeOpacity = 0.42;
    let animNeedsFrame = false;
    let labelsDirty = true;
    const prevCamPos = camera.position.clone();
    const prevTarget = controls.target.clone();
    const centerVec = new THREE.Vector3();
    const topVec = new THREE.Vector3();
    const cameraUp = new THREE.Vector3();
    const labelDomState = new Map<
      string,
      { visible: boolean; x: number; y: number; opacity: string; selected: boolean; hovered: boolean }
    >();

    const disposeNodeEntry = (entry: NodeMeshEntry) => {
      threeScene.remove(entry.mesh);
      entry.mat.dispose();
      if (entry.glowSprite) {
        threeScene.remove(entry.glowSprite);
        (entry.glowSprite.material as THREE.SpriteMaterial).dispose();
      }
      if (entry.warningHalo) {
        threeScene.remove(entry.warningHalo);
        entry.warningHalo.geometry.dispose();
        (entry.warningHalo.material as THREE.MeshBasicMaterial).dispose();
      }
    };

    const clearRingLines = () => {
      for (const ringLoop of ringLines) {
        threeScene.remove(ringLoop);
        ringLoop.geometry.dispose();
        (ringLoop.material as THREE.LineBasicMaterial).dispose();
      }
      ringLines = [];
    };

    const clearEdgeLines = () => {
      if (activeEdgesLine) {
        threeScene.remove(activeEdgesLine);
        activeEdgesLine.geometry.dispose();
        activeEdgesMat?.dispose();
        activeEdgesLine = null;
        activeEdgesMat = null;
      }
      if (suggestedEdgesLine) {
        threeScene.remove(suggestedEdgesLine);
        suggestedEdgesLine.geometry.dispose();
        suggestedEdgesMat?.dispose();
        suggestedEdgesLine = null;
        suggestedEdgesMat = null;
      }
      activeEdgePairs = [];
      suggestedEdgePairs = [];
    };

    const syncEdgeBufferInPlace = (line: THREE.LineSegments | null, pairs: Array<[string, string]>) => {
      if (!line || pairs.length === 0) return;
      const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!attr || attr.count !== pairs.length * 2) return;
      const arr = attr.array as Float32Array;
      let offset = 0;
      for (let i = 0; i < pairs.length; i += 1) {
        const src = nodeMeshes.get(pairs[i][0])?.mesh.position;
        const dst = nodeMeshes.get(pairs[i][1])?.mesh.position;
        if (!src || !dst) {
          offset += 6;
          continue;
        }
        arr[offset++] = src.x;
        arr[offset++] = src.y;
        arr[offset++] = src.z;
        arr[offset++] = dst.x;
        arr[offset++] = dst.y;
        arr[offset++] = dst.z;
      }
      attr.needsUpdate = true;
    };

    const computeOrbVisuals = (node: ConstellationNode) => {
      const rs = node.renderStyle;
      const baseColor = rs?.color
        ? palette.ruleColorMap[rs.color].clone()
        : palette.toneColors[node.tone].clone();
      const accentColor = baseColor.clone().lerp(
        node.isFocal ? palette.processingAccent : new THREE.Color(0xffffff),
        rs?.glow && rs.glow !== 'none' ? 0.52 : 0.36,
      );
      const glowMode = rs?.glow ?? 'none';
      const glowIntensity = glowMode === 'pulse' ? 0.95 : glowMode === 'soft' ? 0.68 : node.isFocal ? 0.6 : 0.14;
      const causticStrength = node.isFocal ? 0.62 : glowMode !== 'none' ? 0.56 : node.tone === 'hub' ? 0.36 : 0.2;
      const pulseSpeed = !prefersReducedMotion ? (glowMode === 'pulse' ? 1.9 : 1.05) : 0;
      const baseScale = Math.max(0.46, node.radius * 0.044);
      const baseOpacity = rs?.opacity ?? 1;
      const needsGlowSprite = Boolean(glowTexture && (node.isFocal || glowMode !== 'none'));
      const baseGlowOpacity = glowMode === 'pulse' ? 0.68 : glowMode === 'soft' ? 0.48 : 0.44;
      const glowScaleMult = glowMode === 'pulse' ? 4.9 : 4.2;
      const needsWarningHalo = (node.waitingOnUser || (node.severityNum ?? 0) >= 3) && glowMode === 'none';
      return {
        baseColor,
        accentColor,
        glowIntensity,
        causticStrength,
        pulseSpeed,
        baseScale,
        baseOpacity,
        needsGlowSprite,
        baseGlowOpacity,
        glowScaleMult,
        needsWarningHalo,
      };
    };

    const applyHighlight = (selectedId: string | null, hoveredId: string | null, connectId: string | null) => {
      const focusId = hoveredId ?? selectedId;
      const spotlight = getSpotlightSets(currentScene, focusId);

      for (const [id, entry] of nodeMeshes) {
        const isHighlighted = !spotlight || spotlight.nodeIds.has(id);
        const isSelected = id === selectedId || id === connectId;
        const isHovered = id === hoveredId;

        entry.targetOpacity = isHighlighted ? entry.baseOpacity : Math.min(entry.baseOpacity, 0.24);
        entry.targetHighlightBoost = isSelected ? 1.0 : isHovered ? 0.72 : 0;
        const scaleMult = isSelected ? 1.16 : isHovered ? 1.1 : 1;
        entry.targetScale = entry.baseScale * scaleMult;
      }

      targetActiveEdgeOpacity = spotlight ? 0.09 : 0.3;
      targetSuggestedEdgeOpacity = spotlight ? 0.14 : 0.42;
      animNeedsFrame = true;
      labelsDirty = true;

      if (spotlight && spotlight.edgeIds.size > 0) {
        const pts: number[] = [];
        const pairs: Array<[string, string]> = [];
        for (const edge of currentScene.edges) {
          if (!spotlight.edgeIds.has(edge.id)) continue;
          const src = nodeMeshes.get(edge.fromId)?.mesh.position;
          const dst = nodeMeshes.get(edge.toId)?.mesh.position;
          if (!src || !dst) continue;
          pts.push(src.x, src.y, src.z, dst.x, dst.y, dst.z);
          pairs.push([edge.fromId, edge.toId]);
        }
        spotlightEdgePairs = pairs;
        spotlightGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        spotlightGeo.computeBoundingSphere();
        spotlightLine.visible = pts.length > 0;
      } else {
        spotlightEdgePairs = [];
        spotlightLine.visible = false;
      }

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

    const projectLabelsDirect = () => {
      const w = viewportW;
      const h = viewportH;
      const curSelected = callbacksRef.current.selectedNodeId;
      const curHovered = hoveredIdRef.current;

      cameraUp.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

      const candidates: Array<{
        node: ConstellationNode;
        el: HTMLDivElement;
        x: number;
        y: number;
        ndcZ: number;
        priority: number;
        boxW: number;
      }> = [];

      const hideLabel = (id: string, el: HTMLDivElement) => {
        const prev = labelDomState.get(id);
        if (prev && !prev.visible) return;
        el.style.opacity = '0';
        el.style.visibility = 'hidden';
        el.classList.remove('is-selected', 'is-hovered');
        labelDomState.set(id, { visible: false, x: -9999, y: -9999, opacity: '0', selected: false, hovered: false });
      };

      for (const node of currentLabelNodes) {
        const el = labelElsRef.current.get(node.id);
        if (!el) continue;
        const entry = nodeMeshes.get(node.id);
        const pos = entry ? entry.mesh.position : null;
        const px = pos ? pos.x : node.x3d;
        const py = pos ? pos.y : node.y3d;
        const pz = pos ? pos.z : node.z3d;
        const radiusWorld = entry ? entry.mesh.scale.x : Math.max(0.46, node.radius * 0.044);

        centerVec.set(px, py, pz).project(camera);
        if (centerVec.z < -1 || centerVec.z > 1) {
          hideLabel(node.id, el);
          continue;
        }
        const cx = (centerVec.x * 0.5 + 0.5) * w;
        const cy = (-centerVec.y * 0.5 + 0.5) * h;
        if (cx < -48 || cx > w + 48 || cy < -24 || cy > h + 36) {
          hideLabel(node.id, el);
          continue;
        }

        topVec
          .set(px + cameraUp.x * radiusWorld, py + cameraUp.y * radiusWorld, pz + cameraUp.z * radiusWorld)
          .project(camera);
        const topY = (-topVec.y * 0.5 + 0.5) * h;
        const screenRadiusPx = Math.max(6, Math.min(72, Math.abs(cy - topY)));
        const anchorY = cy - screenRadiusPx - 6;

        const isSelected = node.id === curSelected;
        const priority =
          (isSelected ? 3000 : 0)
          + (node.isFocal ? 2000 : 0)
          + (node.tone === 'hub' ? 500 : 0)
          + node.degree * 12
          - centerVec.z * 250;
        const textLen = Math.min(node.displayName.length, node.isFocal ? 26 : 18);
        candidates.push({
          node,
          el,
          x: cx,
          y: anchorY,
          ndcZ: centerVec.z,
          priority,
          boxW: Math.max(66, textLen * 6.8 + 18),
        });
      }

      candidates.sort((a, b) => b.priority - a.priority);
      const placed: Array<{ l: number; r: number; t: number; b: number }> = [];
      const boxH = 24;

      for (const item of candidates) {
        const { node, el, x, y, ndcZ, boxW } = item;
        const isSelected = node.id === curSelected;
        const isHovered = node.id === curHovered;
        const isBasePinned = isSelected || node.isFocal;
        const l = x - boxW / 2 - 4;
        const r = x + boxW / 2 + 4;
        const t = y - boxH - 4;
        const b = y + 4;

        let overlaps = false;
        if (!isBasePinned && !isHovered) {
          for (const box of placed) {
            if (l < box.r && r > box.l && t < box.b && b > box.t) {
              overlaps = true;
              break;
            }
          }
        }
        if (overlaps) {
          hideLabel(node.id, el);
          continue;
        }
        if (!isHovered || isBasePinned) placed.push({ l, r, t, b });

        const depthFactor = Math.max(0.5, Math.min(1, 1.18 - Math.max(0, ndcZ) * 0.6));
        const rx = Math.round(x);
        const ry = Math.round(y);
        const quantizedOpacity = (isSelected || isHovered || node.isFocal)
          ? '1'
          : (Math.round(depthFactor * 10) / 10).toFixed(1);
        const prev = labelDomState.get(node.id);

        if (!prev || !prev.visible) el.style.visibility = 'visible';
        if (!prev || prev.x !== rx || prev.y !== ry) {
          el.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -100%)`;
        }
        if (!prev || prev.opacity !== quantizedOpacity) el.style.opacity = quantizedOpacity;
        if (!prev || prev.selected !== isSelected) el.classList.toggle('is-selected', isSelected);
        if (!prev || prev.hovered !== isHovered) el.classList.toggle('is-hovered', isHovered);
        labelDomState.set(node.id, { visible: true, x: rx, y: ry, opacity: quantizedOpacity, selected: isSelected, hovered: isHovered });
      }
    };

    let lastTickMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const renderLoop = () => {
      rafId = 0;
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dtSec = Math.min(0.08, Math.max(0, (nowMs - lastTickMs) * 0.001));
      lastTickMs = nowMs;

      if (flyToCamPos && flyToTarget) {
        camera.position.lerp(flyToCamPos, 0.14);
        controls.target.lerp(flyToTarget, 0.14);
        if (camera.position.distanceTo(flyToCamPos) < 0.04 && controls.target.distanceTo(flyToTarget) < 0.04) {
          camera.position.copy(flyToCamPos);
          controls.target.copy(flyToTarget);
          flyToCamPos = null;
          flyToTarget = null;
        }
      }

      const activeAnimatedId = !prefersReducedMotion
        ? (hoveredIdRef.current ?? callbacksRef.current.selectedNodeId)
        : null;

      let stillFading = false;
      let anyNodeMoved = false;
      const fadeRate = prefersReducedMotion ? 1 : (1 - Math.exp(-12 * Math.max(dtSec, 0.016)));
      const posEase = prefersReducedMotion ? 1 : (1 - Math.exp(-8.5 * Math.max(dtSec, 0.016)));
      for (const [id, entry] of nodeMeshes) {
        const posDistSq = entry.mesh.position.distanceToSquared(entry.targetPosition);
        if (posDistSq > 1e-4) {
          entry.mesh.position.lerp(entry.targetPosition, posEase);
          if (entry.mesh.position.distanceToSquared(entry.targetPosition) <= 1e-4) {
            entry.mesh.position.copy(entry.targetPosition);
          } else {
            stillFading = true;
          }
          entry.glowSprite?.position.copy(entry.mesh.position);
          entry.warningHalo?.position.copy(entry.mesh.position);
          anyNodeMoved = true;
        }

        const uOpacity = entry.mat.uniforms.uOpacity;
        let curOp = Number(uOpacity.value);
        const dOp = entry.targetOpacity - curOp;
        if (Math.abs(dOp) > 0.008) {
          curOp += dOp * fadeRate;
          uOpacity.value = curOp;
          stillFading = true;
        } else if (curOp !== entry.targetOpacity) {
          curOp = entry.targetOpacity;
          uOpacity.value = curOp;
        }
        const needsAlpha = curOp < 0.99;
        if (entry.mat.transparent !== needsAlpha) entry.mat.transparent = needsAlpha;

        const uBoost = entry.mat.uniforms.uHighlightBoost;
        const curBoost = Number(uBoost.value);
        const dBoost = entry.targetHighlightBoost - curBoost;
        if (Math.abs(dBoost) > 0.01) {
          uBoost.value = curBoost + dBoost * fadeRate;
          stillFading = true;
        } else if (curBoost !== entry.targetHighlightBoost) {
          uBoost.value = entry.targetHighlightBoost;
        }

        const isAnimatedNode = id === activeAnimatedId;
        if (isAnimatedNode) {
          entry.mat.uniforms.uTime.value = Number(entry.mat.uniforms.uTime.value) + dtSec;
        }

        const curScale = entry.mesh.scale.x;
        const dScale = entry.targetScale - curScale;
        if (Math.abs(dScale) > 0.004) {
          entry.mesh.scale.setScalar(curScale + dScale * fadeRate);
          stillFading = true;
        } else if (curScale !== entry.targetScale) {
          entry.mesh.scale.setScalar(entry.targetScale);
        }

        if (entry.glowSprite) {
          const t = Number(entry.mat.uniforms.uTime.value);
          const pulseFactor = isAnimatedNode && entry.pulseSpeed > 0
            ? (0.82 + 0.18 * Math.sin(t * entry.pulseSpeed + entry.phaseOffset))
            : 1;
          (entry.glowSprite.material as THREE.SpriteMaterial).opacity =
            entry.baseGlowOpacity * curOp * pulseFactor;
        }
      }
      if (activeEdgesMat) {
        const dEdge = targetActiveEdgeOpacity - activeEdgesMat.opacity;
        if (Math.abs(dEdge) > 0.006) {
          activeEdgesMat.opacity += dEdge * fadeRate;
          stillFading = true;
        } else {
          activeEdgesMat.opacity = targetActiveEdgeOpacity;
        }
      }
      if (suggestedEdgesMat) {
        const dSug = targetSuggestedEdgeOpacity - suggestedEdgesMat.opacity;
        if (Math.abs(dSug) > 0.006) {
          suggestedEdgesMat.opacity += dSug * fadeRate;
          stillFading = true;
        } else {
          suggestedEdgesMat.opacity = targetSuggestedEdgeOpacity;
        }
      }
      animNeedsFrame = stillFading;

      if (anyNodeMoved) {
        syncEdgeBufferInPlace(activeEdgesLine, activeEdgePairs);
        syncEdgeBufferInPlace(suggestedEdgesLine, suggestedEdgePairs);
        if (spotlightLine.visible) syncEdgeBufferInPlace(spotlightLine, spotlightEdgePairs);
        if (selectionGlow && selectionGlow.visible) {
          const anchorId = hoveredIdRef.current ?? callbacksRef.current.selectedNodeId ?? callbacksRef.current.connectSourceId;
          const anchorEntry = anchorId ? nodeMeshes.get(anchorId) : null;
          if (anchorEntry) selectionGlow.position.copy(anchorEntry.mesh.position);
        }
        labelsDirty = true;
      }

      controls.update();

      const camDelta = camera.position.distanceToSquared(prevCamPos) + controls.target.distanceToSquared(prevTarget);
      if (camDelta > 1e-6) {
        for (const entry of nodeMeshes.values()) {
          entry.warningHalo?.lookAt(camera.position);
        }
        labelsDirty = true;
      }

      renderer.render(threeScene, camera);

      const isMovingCamera = isPointerDragging || camDelta > 1e-5;
      if (labelsDirty && (!isMovingCamera || nowMs - lastLabelProjectMs >= 28)) {
        projectLabelsDirect();
        lastLabelProjectMs = nowMs;
        labelsDirty = false;
      }

      prevCamPos.copy(camera.position);
      prevTarget.copy(controls.target);

      const pageVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
      if (!pageVisible) return;

      if (isPointerDragging || flyToCamPos !== null || animNeedsFrame || camDelta > 1e-6 || labelsDirty) {
        rafId = requestAnimationFrame(renderLoop);
      } else if (activeAnimatedId !== null && idleShimmerTimer === null) {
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

    const reconcileScene = (
      nextScene: ConstellationScene,
      nextLabelNodes: ConstellationNode[],
      nextLayoutSig: string,
    ) => {
      const isLayoutSwitch = lastLayoutSignature !== null && lastLayoutSignature !== nextLayoutSig;
      lastLayoutSignature = nextLayoutSig;
      currentScene = nextScene;
      currentLabelNodes = nextLabelNodes;

      // Rebuild orbital rings only on mount or explicit layout/focal switch.
      if (isLayoutSwitch || ringLines.length !== nextScene.rings.length) {
        clearRingLines();
        for (const ring of nextScene.rings) {
          const r = ring.radius * 0.045;
          const pts: THREE.Vector3[] = [];
          for (let i = 0; i < 128; i += 1) {
            const theta = (i / 128) * Math.PI * 2;
            pts.push(new THREE.Vector3(Math.cos(theta) * r, 0, Math.sin(theta) * r));
          }
          const ringGeo = new THREE.BufferGeometry().setFromPoints(pts);
          const ringMat = new THREE.LineBasicMaterial({
            color: palette.secondaryColor,
            transparent: true,
            opacity: 0.24,
          });
          const ringLoop = new THREE.LineLoop(ringGeo, ringMat);
          ringLoop.rotation.x = ring.tiltX;
          ringLoop.rotation.z = ring.tiltZ;
          threeScene.add(ringLoop);
          ringLines.push(ringLoop);
        }
      }

      // Diff nodes in place: remove only departed nodes, keep existing nodes stationary on live data updates, add only newly matching nodes.
      const nextNodeIds = new Set(nextScene.nodes.map((n) => n.id));
      for (const [id, entry] of nodeMeshes) {
        if (!nextNodeIds.has(id)) {
          disposeNodeEntry(entry);
          nodeMeshes.delete(id);
          labelDomState.delete(id);
        }
      }

      const spriteBlending = palette.isLightTheme ? THREE.NormalBlending : THREE.AdditiveBlending;
      for (const node of nextScene.nodes) {
        const v = computeOrbVisuals(node);
        const existing = nodeMeshes.get(node.id);
        if (existing) {
          existing.node = node;
          existing.baseScale = v.baseScale;
          existing.baseOpacity = v.baseOpacity;
          existing.baseGlowOpacity = v.baseGlowOpacity;
          existing.pulseSpeed = v.pulseSpeed;
          (existing.mat.uniforms.uBaseColor.value as THREE.Color).copy(v.baseColor);
          (existing.mat.uniforms.uAccentColor.value as THREE.Color).copy(v.accentColor);
          (existing.mat.uniforms.uGlowColor.value as THREE.Color).copy(v.baseColor);
          existing.mat.uniforms.uGlowIntensity.value = v.glowIntensity;
          existing.mat.uniforms.uCausticStrength.value = v.causticStrength;
          existing.mat.uniforms.uPulseSpeed.value = v.pulseSpeed;
          existing.mat.uniforms.uWarmWeight.value = computeWarmBaseWeight(v.baseColor);

          // Relocate existing spheres ONLY on an explicit layout/focal switch — glide smoothly instead of snapping, never relocating on streamed data updates.
          if (isLayoutSwitch) {
            existing.targetPosition.set(node.x3d, node.y3d, node.z3d);
            if (prefersReducedMotion) {
              existing.mesh.position.copy(existing.targetPosition);
              existing.glowSprite?.position.copy(existing.mesh.position);
              existing.warningHalo?.position.copy(existing.mesh.position);
            }
          }

          if (v.needsGlowSprite && glowTexture) {
            if (!existing.glowSprite) {
              const spriteMat = new THREE.SpriteMaterial({
                map: glowTexture,
                color: v.baseColor,
                transparent: true,
                opacity: v.baseGlowOpacity * v.baseOpacity,
                depthWrite: false,
                blending: spriteBlending,
              });
              const sprite = new THREE.Sprite(spriteMat);
              sprite.position.copy(existing.mesh.position);
              sprite.scale.setScalar(v.baseScale * v.glowScaleMult);
              threeScene.add(sprite);
              existing.glowSprite = sprite;
            } else {
              const sMat = existing.glowSprite.material as THREE.SpriteMaterial;
              sMat.color.copy(v.baseColor);
              sMat.blending = spriteBlending;
              existing.glowSprite.scale.setScalar(v.baseScale * v.glowScaleMult);
            }
          } else if (existing.glowSprite) {
            threeScene.remove(existing.glowSprite);
            (existing.glowSprite.material as THREE.SpriteMaterial).dispose();
            existing.glowSprite = null;
          }

          if (v.needsWarningHalo) {
            if (!existing.warningHalo) {
              const haloGeo = new THREE.RingGeometry(v.baseScale * 1.28, v.baseScale * 1.44, 48);
              const haloMat = new THREE.MeshBasicMaterial({
                color: palette.warningColor,
                side: THREE.DoubleSide,
                transparent: true,
                opacity: 0.85,
              });
              const halo = new THREE.Mesh(haloGeo, haloMat);
              halo.position.copy(existing.mesh.position);
              halo.lookAt(camera.position);
              threeScene.add(halo);
              existing.warningHalo = halo;
            }
          } else if (existing.warningHalo) {
            threeScene.remove(existing.warningHalo);
            existing.warningHalo.geometry.dispose();
            (existing.warningHalo.material as THREE.MeshBasicMaterial).dispose();
            existing.warningHalo = null;
          }
          continue;
        }

        const animateEntrance = hasMountedInitialScene && !prefersReducedMotion;
        const phaseOffset = ((nextPhaseIdx++) * 1.37) % (Math.PI * 2);
        const mat = createConstellationOrbMaterial({
          baseColor: v.baseColor,
          accentColor: v.accentColor,
          glowColor: v.baseColor,
          glowIntensity: v.glowIntensity,
          causticStrength: v.causticStrength,
          phaseOffset,
          pulseSpeed: v.pulseSpeed,
          opacity: animateEntrance ? 0.01 : v.baseOpacity,
          isLightTheme: palette.isLightTheme,
          initialTime: 3.2 + phaseOffset,
        });
        const mesh = new THREE.Mesh(sphereGeoCache, mat);
        mesh.scale.setScalar(animateEntrance ? v.baseScale * 0.25 : v.baseScale);
        mesh.position.set(node.x3d, node.y3d, node.z3d);
        mesh.userData = { nodeId: node.id };
        threeScene.add(mesh);

        let glowSprite: THREE.Sprite | null = null;
        if (v.needsGlowSprite && glowTexture) {
          const spriteMat = new THREE.SpriteMaterial({
            map: glowTexture,
            color: v.baseColor,
            transparent: true,
            opacity: v.baseGlowOpacity * v.baseOpacity,
            depthWrite: false,
            blending: spriteBlending,
          });
          glowSprite = new THREE.Sprite(spriteMat);
          glowSprite.position.copy(mesh.position);
          glowSprite.scale.setScalar(v.baseScale * v.glowScaleMult);
          threeScene.add(glowSprite);
        }

        let warningHalo: THREE.Mesh | null = null;
        if (v.needsWarningHalo) {
          const haloGeo = new THREE.RingGeometry(v.baseScale * 1.28, v.baseScale * 1.44, 48);
          const haloMat = new THREE.MeshBasicMaterial({
            color: palette.warningColor,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.85,
          });
          warningHalo = new THREE.Mesh(haloGeo, haloMat);
          warningHalo.position.copy(mesh.position);
          warningHalo.lookAt(camera.position);
          threeScene.add(warningHalo);
        }

        nodeMeshes.set(node.id, {
          mesh,
          mat,
          targetPosition: new THREE.Vector3(node.x3d, node.y3d, node.z3d),
          baseScale: v.baseScale,
          baseOpacity: v.baseOpacity,
          targetOpacity: v.baseOpacity,
          targetScale: v.baseScale,
          targetHighlightBoost: 0,
          glowSprite,
          warningHalo,
          baseGlowOpacity: v.baseGlowOpacity,
          pulseSpeed: v.pulseSpeed,
          phaseOffset,
          node,
        });
      }

      hasMountedInitialScene = true;
      pickableMeshes = Array.from(nodeMeshes.values(), (entry) => entry.mesh);

      // Rebuild batched edge segments anchored strictly to every node's live mesh position.
      clearEdgeLines();
      const activeEdgePositions: number[] = [];
      const suggestedEdgePositions: number[] = [];
      for (const edge of nextScene.edges) {
        const src = nodeMeshes.get(edge.fromId)?.mesh.position;
        const dst = nodeMeshes.get(edge.toId)?.mesh.position;
        if (!src || !dst) continue;
        if (edge.state === 'suggested') {
          suggestedEdgePositions.push(src.x, src.y, src.z, dst.x, dst.y, dst.z);
          suggestedEdgePairs.push([edge.fromId, edge.toId]);
        } else {
          activeEdgePositions.push(src.x, src.y, src.z, dst.x, dst.y, dst.z);
          activeEdgePairs.push([edge.fromId, edge.toId]);
        }
      }
      if (activeEdgePositions.length > 0) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(activeEdgePositions, 3));
        activeEdgesMat = new THREE.LineBasicMaterial({
          color: palette.secondaryColor,
          transparent: true,
          opacity: targetActiveEdgeOpacity,
        });
        activeEdgesLine = new THREE.LineSegments(geo, activeEdgesMat);
        threeScene.add(activeEdgesLine);
      }
      if (suggestedEdgePositions.length > 0) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(suggestedEdgePositions, 3));
        suggestedEdgesMat = new THREE.LineBasicMaterial({
          color: palette.primaryColor,
          transparent: true,
          opacity: targetSuggestedEdgeOpacity,
        });
        suggestedEdgesLine = new THREE.LineSegments(geo, suggestedEdgesMat);
        threeScene.add(suggestedEdgesLine);
      }

      if (hoveredIdRef.current && !nodeMeshes.has(hoveredIdRef.current)) {
        hoveredIdRef.current = null;
      }
      applyHighlight(callbacksRef.current.selectedNodeId, hoveredIdRef.current, callbacksRef.current.connectSourceId);
      labelsDirty = true;
      scheduleRender();
    };

    const resetCamera = () => {
      flyToCamPos = defaultCameraPos.clone();
      flyToTarget = defaultTarget.clone();
      scheduleRender();
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;
    let lastHoverCheckMs = 0;
    let pendingHoverId: string | null = null;
    let hoverIntentTimer: number | null = null;

    const commitHover = (nextHoveredId: string | null) => {
      if (nextHoveredId === hoveredIdRef.current) return;
      hoveredIdRef.current = nextHoveredId;
      applyHighlight(callbacksRef.current.selectedNodeId, nextHoveredId, callbacksRef.current.connectSourceId);
      scheduleRender();
    };

    const clearHoverTimer = () => {
      if (hoverIntentTimer !== null) {
        window.clearTimeout(hoverIntentTimer);
        hoverIntentTimer = null;
      }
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

    const handlePointerDown = (event: PointerEvent) => {
      pointerDownPos = { x: event.clientX, y: event.clientY };
      isPointerDragging = true;
      clearHoverTimer();
      pendingHoverId = null;
      flyToCamPos = null;
      flyToTarget = null;
      scheduleRender();
    };
    const handlePointerUp = () => {
      isPointerDragging = false;
      scheduleRender();
    };
    const handlePointerMove = (event: PointerEvent) => {
      if (isPointerDragging) return;
      const now = performance.now();
      if (now - lastHoverCheckMs < 36) return;
      lastHoverCheckMs = now;
      const hit = pickNode(event);
      const nextHoveredId = hit?.id ?? null;
      renderer.domElement.style.cursor = nextHoveredId ? 'pointer' : 'grab';
      if (nextHoveredId === pendingHoverId) return;
      pendingHoverId = nextHoveredId;
      clearHoverTimer();
      if (nextHoveredId === hoveredIdRef.current) return;
      const delayMs = nextHoveredId ? 85 : 65;
      hoverIntentTimer = window.setTimeout(() => {
        hoverIntentTimer = null;
        if (!isPointerDragging && pendingHoverId === nextHoveredId) commitHover(nextHoveredId);
      }, delayMs);
    };
    const handlePointerLeave = () => {
      clearHoverTimer();
      pendingHoverId = null;
      renderer.domElement.style.cursor = 'grab';
      commitHover(null);
    };
    const handleClick = (event: MouseEvent) => {
      if (pointerDownPos && Math.hypot(event.clientX - pointerDownPos.x, event.clientY - pointerDownPos.y) > 6) {
        return;
      }
      const hit = pickNode(event);
      if (!hit) return;
      const { connectSourceId: srcId } = callbacksRef.current;
      if (srcId && srcId !== hit.id) callbacksRef.current.onConnectTarget(hit);
      else callbacksRef.current.onSelectNode(hit);
    };
    const handleDblClick = (event: MouseEvent) => {
      const hit = pickNode(event);
      if (hit) callbacksRef.current.onFocusNode(hit);
    };

    const handleControlsStart = () => {
      isPointerDragging = true;
      flyToCamPos = null;
      flyToTarget = null;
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
    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
    renderer.domElement.addEventListener('click', handleClick);
    renderer.domElement.addEventListener('dblclick', handleDblClick);

    const syncThemeColors = () => {
      palette = readConstellationPalette(colorProbe);
      const nextBlending = palette.isLightTheme ? THREE.NormalBlending : THREE.AdditiveBlending;
      for (const ringLoop of ringLines) {
        (ringLoop.material as THREE.LineBasicMaterial).color.copy(palette.secondaryColor);
      }
      if (activeEdgesMat) activeEdgesMat.color.copy(palette.secondaryColor);
      if (suggestedEdgesMat) suggestedEdgesMat.color.copy(palette.primaryColor);
      spotlightMat.color.copy(palette.primaryColor);
      if (selectionGlow) {
        const selMat = selectionGlow.material as THREE.SpriteMaterial;
        selMat.color.copy(palette.primaryColor);
        selMat.blending = nextBlending;
        selMat.needsUpdate = true;
      }
      for (const entry of nodeMeshes.values()) {
        const v = computeOrbVisuals(entry.node);
        (entry.mat.uniforms.uBaseColor.value as THREE.Color).copy(v.baseColor);
        (entry.mat.uniforms.uAccentColor.value as THREE.Color).copy(v.accentColor);
        (entry.mat.uniforms.uGlowColor.value as THREE.Color).copy(v.baseColor);
        entry.mat.uniforms.uIsLightTheme.value = palette.isLightTheme ? 1.0 : 0.0;
        entry.mat.uniforms.uWarmWeight.value = computeWarmBaseWeight(v.baseColor);
        if (entry.glowSprite) {
          const sMat = entry.glowSprite.material as THREE.SpriteMaterial;
          sMat.color.copy(v.baseColor);
          sMat.blending = nextBlending;
          sMat.needsUpdate = true;
        }
        if (entry.warningHalo) {
          (entry.warningHalo.material as THREE.MeshBasicMaterial).color.copy(palette.warningColor);
        }
      }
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

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      viewportW = Math.max(container.clientWidth, 320);
      viewportH = Math.max(container.clientHeight, 260);
      camera.aspect = viewportW / viewportH;
      camera.updateProjectionMatrix();
      renderer.setSize(viewportW, viewportH, false);
      labelsDirty = true;
      scheduleRender();
    });
    resizeObserver.observe(container);

    engineRef.current = {
      reconcileScene,
      applyHighlight,
      resetCamera,
      scheduleRender,
    };

    reconcileScene(
      initialSceneRef.current.scene,
      initialSceneRef.current.labelNodes,
      initialSceneRef.current.effectiveLayoutSig,
    );

    return () => {
      clearHoverTimer();
      if (idleShimmerTimer !== null) window.clearTimeout(idleShimmerTimer);
      if (rafId) cancelAnimationFrame(rafId);
      themeObserver?.disconnect();
      resizeObserver.disconnect();
      controls.removeEventListener('start', handleControlsStart);
      controls.removeEventListener('change', handleControlsChange);
      controls.removeEventListener('end', handleControlsEnd);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
      renderer.domElement.removeEventListener('click', handleClick);
      renderer.domElement.removeEventListener('dblclick', handleDblClick);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      for (const entry of nodeMeshes.values()) disposeNodeEntry(entry);
      nodeMeshes.clear();
      clearRingLines();
      clearEdgeLines();
      if (selectionGlow) (selectionGlow.material as THREE.SpriteMaterial).dispose();
      spotlightGeo.dispose();
      spotlightMat.dispose();
      sphereGeoCache.dispose();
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

  // Lightweight in-place highlight update on selection/connect changes.
  useEffect(() => {
    engineRef.current?.applyHighlight(selectedNodeId, hoveredIdRef.current, connectSourceId);
    engineRef.current?.scheduleRender();
  }, [selectedNodeId, connectSourceId]);

  return (
    <div className="constellation-canvas-wrap constellation-canvas-wrap--3d">
      <div className="constellation-zoom-controls" role="group" aria-label="3D map controls">
        <button
          type="button"
          className="graph-lens-btn graph-lens-btn--subtle"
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
      <div className="constellation-3d-labels" aria-hidden="true">
        {labelNodes.map((node) => (
          <div
            key={node.id}
            ref={(el) => {
              if (el) labelElsRef.current.set(node.id, el);
              else labelElsRef.current.delete(node.id);
            }}
            className={`constellation-3d-label${node.isFocal ? ' is-focal' : ''}`}
          >
            {truncateLabel(node.displayName, node.isFocal ? 26 : 18)}
          </div>
        ))}
      </div>
      <div className="constellation-3d-hint">
        Drag to orbit · Scroll to zoom · Click to inspect · Double-click to focus
      </div>
      <ConstellationLegend dynamicItems={scene.dynamicLegendItems} />
    </div>
  );
}
