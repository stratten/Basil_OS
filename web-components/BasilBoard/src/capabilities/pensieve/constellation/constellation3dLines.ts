import * as THREE from 'three';
import type { ConstellationEdge, ConstellationScene } from './constellationScene';
import { createOrbitPathPoints } from './constellation3dGeometry';
import { SHELL_MAX_LATITUDE } from './constellationSolarLayout';
import { spriteBlendingFor, type ResolvedConstellationPalette } from './constellation3dVisuals';
import { BLOOM_LAYER } from './constellation3dBloom';
import { applyDepthFade, type DepthFadeUniforms } from './constellation3dDepthFade';
import { FLARE_FLOATS_PER_EDGE, writeEdge, type NodeRadiusSource } from './constellation3dEdgeGeometry';
import { createEdgeFlare } from './constellation3dEdgeFlare';

export type { NodeRadiusSource };

type NodePosition = (nodeId: string) => THREE.Vector3 | undefined;
/** The settled color of a node's orb, or undefined for a node that is not drawn. */
export type NodeColorSource = (nodeId: string) => THREE.Color | undefined;
type EdgePair = [string, string];

/** The brightness of an edge's filament: 0.3 for active edges, 0.42 for suggested ones, and 0.09 and 0.14 while another item is spotlighted. */
const ACTIVE_EDGE_OPACITY = 0.3;
const SUGGESTED_EDGE_OPACITY = 0.42;
const DIMMED_ACTIVE_EDGE_OPACITY = 0.09;
const DIMMED_SUGGESTED_EDGE_OPACITY = 0.14;
/** How opaque the spotlight over the focused item's edges is; its cones match it so they read as the ends of those lines. */
const SPOTLIGHT_OPACITY = 0.92;
/** On a light background a translucent line shows far less than it does on a dark one, where it also adds light, so every edge is drawn this much stronger on light themes. */
const LIGHT_THEME_EDGE_OPACITY_SCALE = 1.9;
const MAX_EDGE_OPACITY = 0.8;
/** The opacities an edge batch rests at and dims to while another item is spotlighted, for the given theme. */
function edgeOpacitiesFor(palette: ResolvedConstellationPalette, base: number, dimmed: number): { base: number; dimmed: number } {
  const scale = palette.isLightTheme ? LIGHT_THEME_EDGE_OPACITY_SCALE : 1;
  return { base: Math.min(base * scale, MAX_EDGE_OPACITY), dimmed: Math.min(dimmed * scale, MAX_EDGE_OPACITY) };
}
const RING_EQUATOR_OPACITY = 0.24;
const RING_BAND_EDGE_OPACITY = 0.1;
/** How far each end of an edge leans toward the color of the orb it meets, the rest being the edge's own tint (secondary for active links, primary for suggested ones), so an edge reads as a filament running from one orb's color into the other's while the two kinds of edge stay distinguishable. */
const EDGE_NODE_COLOR_WEIGHT = 0.72;

export interface ConstellationLines {
  /** Rebuilds the orbit rings when forced (layout switch) or when the ring count changed. */
  syncRings: (rings: ConstellationScene['rings'], palette: ResolvedConstellationPalette, force: boolean) => void;
  /** Rebuilds the batched edge segments from the nodes' live positions; edges with a missing end are skipped. With `animate`, new edges fade in and removed edges fade out. */
  rebuildEdges: (edges: ConstellationEdge[], positionOf: NodePosition, palette: ResolvedConstellationPalette, animate: boolean) => void;
  /** Where an edge end gets the color of its orb. Set once; the edges read it whenever they are built or recolored. */
  setNodeColorSource: (colorOf: NodeColorSource) => void;
  /** Recolors the existing edge ends from the orbs' current colors, for when orbs recolor without the edges being rebuilt. */
  refreshEdgeColors: () => void;
  /** How big each orb is, so edges can end on its surface instead of at its center. Set once; read whenever edges are built or moved. */
  setNodeRadiusSource: (radiusOf: NodeRadiusSource) => void;
  /** Draws the spotlight over `edges`, or clears it when null; also dims the ordinary edges while a spotlight is active. */
  setSpotlight: (edges: ConstellationEdge[] | null, positionOf: NodePosition) => void;
  /** Eases edge opacity toward its target; returns true while still fading. */
  stepOpacity: (fadeRate: number) => boolean;
  /** Moves existing edge vertices to follow gliding nodes without rebuilding buffers. */
  syncPositions: (positionOf: NodePosition) => void;
  applyTheme: (palette: ResolvedConstellationPalette) => void;
  dispose: () => void;
}

function fillEdgeBuffer(line: THREE.LineSegments, pairs: EdgePair[], positionOf: NodePosition, radiusOf: NodeRadiusSource, cones?: THREE.InterleavedBuffer): void {
  if (pairs.length === 0) return;
  const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!attr || attr.count !== pairs.length * 2) return;
  const arr = attr.array as Float32Array;
  const coneArr = cones && cones.count === pairs.length * 2 ? (cones.array as Float32Array) : undefined;
  let offset = 0;
  for (let i = 0; i < pairs.length; i += 1) {
    const src = positionOf(pairs[i][0]);
    const dst = positionOf(pairs[i][1]);
    if (!src || !dst) {
      offset += 6;
      continue;
    }
    offset = writeEdge(arr, offset, src, dst, pairs[i][0], pairs[i][1], radiusOf, coneArr, i * FLARE_FLOATS_PER_EDGE);
  }
  attr.needsUpdate = true;
  if (coneArr && cones) cones.needsUpdate = true;
}

function collectSegments(
  edges: ReadonlyArray<Pick<ConstellationEdge, 'fromId' | 'toId'>>,
  positionOf: NodePosition,
  radiusOf: NodeRadiusSource,
  withCones: boolean,
): { positions: number[]; cones: number[]; pairs: EdgePair[] } {
  const positions: number[] = [];
  const cones: number[] = [];
  const pairs: EdgePair[] = [];
  for (const edge of edges) {
    const src = positionOf(edge.fromId);
    const dst = positionOf(edge.toId);
    if (!src || !dst) continue;
    writeEdge(positions, positions.length, src, dst, edge.fromId, edge.toId, radiusOf, withCones ? cones : undefined, cones.length);
    pairs.push([edge.fromId, edge.toId]);
  }
  return { positions, cones, pairs };
}

interface BatchedEdge {
  id: string;
  fromId: string;
  toId: string;
  alpha: number;
  targetAlpha: number;
}

/** A batch of edges drawn as one LineSegments with an eased opacity. Each edge also carries its own alpha in a vertex color, so edges an agent adds or removes fade in and out instead of popping. */
function createEdgeBatch(threeScene: THREE.Scene, initialBaseOpacity: number, initialDimmedOpacity: number, depthFade?: DepthFadeUniforms) {
  let baseOpacity = initialBaseOpacity;
  let dimmedOpacity = initialDimmedOpacity;
  let isDimmed = false;
  let line: THREE.LineSegments | null = null;
  let mat: THREE.LineBasicMaterial | null = null;
  let color = new THREE.Color();
  let colorOf: NodeColorSource = () => undefined;
  let blending: THREE.Blending = THREE.NormalBlending;
  const endColor = new THREE.Color();
  let entries: BatchedEdge[] = [];
  let drawn: BatchedEdge[] = [];
  let lastPositionOf: NodePosition = () => undefined;
  let radiusOf: NodeRadiusSource = () => 0;
  let targetOpacity = initialBaseOpacity;
  const flare = createEdgeFlare(threeScene, depthFade);

  const disposeLine = () => {
    if (!line) return;
    threeScene.remove(line);
    line.geometry.dispose();
    mat?.dispose();
    line = null;
    mat = null;
    flare.dispose();
  };

  const writeAlphas = () => {
    const attr = line?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!attr) return;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < drawn.length; i += 1) {
      arr[i * 8 + 3] = drawn[i].alpha;
      arr[i * 8 + 7] = drawn[i].alpha;
      flare.setEdgeAlpha(i, drawn[i].alpha);
    }
    flare.commitColors();
    attr.needsUpdate = true;
  };

  /** Each end of an edge takes the edge's tint leaning toward its orb's color, and the GPU blends along the segment between the two ends. The cone at each orb takes the color of the end it continues, so cone and filament are one color where they meet. */
  const writeColors = () => {
    const attr = line?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!attr) return;
    const arr = attr.array as Float32Array;
    const paintEnd = (offset: number, nodeId: string, edgeIndex: number, end: number) => {
      endColor.copy(color);
      const nodeColor = colorOf(nodeId);
      if (nodeColor) endColor.lerp(nodeColor, EDGE_NODE_COLOR_WEIGHT);
      arr[offset] = endColor.r;
      arr[offset + 1] = endColor.g;
      arr[offset + 2] = endColor.b;
      flare.setEndColor(edgeIndex, end, endColor.r, endColor.g, endColor.b);
    };
    for (let i = 0; i < drawn.length; i += 1) {
      paintEnd(i * 8, drawn[i].fromId, i, 0);
      paintEnd(i * 8 + 4, drawn[i].toId, i, 1);
    }
    flare.commitColors();
    attr.needsUpdate = true;
  };

  const buildLine = () => {
    const opacity = mat?.opacity ?? targetOpacity;
    disposeLine();
    const visible = entries.filter((entry) => lastPositionOf(entry.fromId) && lastPositionOf(entry.toId));
    drawn = visible;
    if (visible.length === 0) return;
    const segments = collectSegments(visible, lastPositionOf, radiusOf, true);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(segments.positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(visible.length * 8).fill(1), 4));
    // The material color stays white: the ends carry the color, and the material only supplies the shared opacity. Edges do not write depth, so where they cross they add their light together instead of one hiding the other.
    mat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity, vertexColors: true, blending, depthWrite: false });
    if (depthFade) applyDepthFade(mat, depthFade);
    line = new THREE.LineSegments(geo, mat);
    line.layers.enable(BLOOM_LAYER);
    threeScene.add(line);
    flare.rebuild(visible.length, segments.cones, blending, opacity);
    writeAlphas();
    writeColors();
  };

  return {
    clear() {
      disposeLine();
      entries = [];
      drawn = [];
    },
    rebuild(edges: ConstellationEdge[], positionOf: NodePosition, nextColor: THREE.Color, animate: boolean) {
      lastPositionOf = positionOf;
      color = nextColor.clone();
      const previous = new Map(entries.map((entry) => [entry.id, entry]));
      const next: BatchedEdge[] = edges.map((edge) => ({
        id: edge.id,
        fromId: edge.fromId,
        toId: edge.toId,
        alpha: previous.get(edge.id)?.alpha ?? (animate ? 0 : 1),
        targetAlpha: 1,
      }));
      if (animate) {
        const kept = new Set(next.map((entry) => entry.id));
        for (const entry of entries) {
          if (!kept.has(entry.id) && entry.alpha > 0.01) next.push({ ...entry, targetAlpha: 0 });
        }
      }
      entries = next;
      buildLine();
    },
    setDimmed(dimmed: boolean) {
      isDimmed = dimmed;
      targetOpacity = dimmed ? dimmedOpacity : baseOpacity;
    },
    /** Changes the opacities the batch rests at and dims to, easing toward the new one, for a theme change. */
    setOpacities(nextBase: number, nextDimmed: number) {
      baseOpacity = nextBase;
      dimmedOpacity = nextDimmed;
      targetOpacity = isDimmed ? dimmedOpacity : baseOpacity;
    },
    stepOpacity(fadeRate: number): boolean {
      if (!mat) return false;
      let fading = false;
      const delta = targetOpacity - mat.opacity;
      if (Math.abs(delta) > 0.006) {
        mat.opacity += delta * fadeRate;
        flare.setOpacity(mat.opacity);
        fading = true;
      } else {
        mat.opacity = targetOpacity;
        flare.setOpacity(targetOpacity);
      }
      let alphaChanged = false;
      let departedCount = 0;
      for (const entry of entries) {
        const dAlpha = entry.targetAlpha - entry.alpha;
        if (dAlpha === 0) continue;
        alphaChanged = true;
        if (Math.abs(dAlpha) > 0.01) {
          entry.alpha += dAlpha * fadeRate;
          fading = true;
        } else {
          entry.alpha = entry.targetAlpha;
          if (entry.targetAlpha === 0) departedCount += 1;
        }
      }
      if (departedCount > 0) {
        entries = entries.filter((entry) => entry.targetAlpha !== 0 || entry.alpha > 0);
        buildLine();
      } else if (alphaChanged) {
        writeAlphas();
      }
      return fading;
    },
    syncPositions(positionOf: NodePosition) {
      lastPositionOf = positionOf;
      if (line) fillEdgeBuffer(line, drawn.map((entry) => [entry.fromId, entry.toId] as EdgePair), positionOf, radiusOf, flare.coneBuffer());
    },
    setColor(nextColor: THREE.Color) {
      color = nextColor.clone();
      writeColors();
    },
    setColorSource(nextSource: NodeColorSource) {
      colorOf = nextSource;
    },
    setRadiusSource(nextSource: NodeRadiusSource) {
      radiusOf = nextSource;
    },
    refreshColors() {
      writeColors();
    },
    setBlending(nextBlending: THREE.Blending) {
      blending = nextBlending;
      if (mat && mat.blending !== nextBlending) {
        mat.blending = nextBlending;
        mat.needsUpdate = true;
      }
      flare.setBlending(nextBlending);
    },
  };
}

/** Owns every line in the 3D map: orbit rings, active and suggested edges, and the spotlight over the focused node's edges. */
export function createConstellationLines(threeScene: THREE.Scene, palette: ResolvedConstellationPalette, depthFade?: DepthFadeUniforms): ConstellationLines {
  let ringLines: THREE.LineLoop[] = [];
  let syncedRingCount = 0;
  const activeEdges = createEdgeBatch(threeScene, ACTIVE_EDGE_OPACITY, DIMMED_ACTIVE_EDGE_OPACITY, depthFade);
  const suggestedEdges = createEdgeBatch(threeScene, SUGGESTED_EDGE_OPACITY, DIMMED_SUGGESTED_EDGE_OPACITY, depthFade);
  const applyEdgeOpacities = (forPalette: ResolvedConstellationPalette) => {
    const active = edgeOpacitiesFor(forPalette, ACTIVE_EDGE_OPACITY, DIMMED_ACTIVE_EDGE_OPACITY);
    const suggested = edgeOpacitiesFor(forPalette, SUGGESTED_EDGE_OPACITY, DIMMED_SUGGESTED_EDGE_OPACITY);
    activeEdges.setOpacities(active.base, active.dimmed);
    suggestedEdges.setOpacities(suggested.base, suggested.dimmed);
  };
  applyEdgeOpacities(palette);

  const spotlightGeo = new THREE.BufferGeometry();
  spotlightGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(0), 3));
  const spotlightMat = new THREE.LineBasicMaterial({
    color: palette.primaryColor,
    transparent: true,
    opacity: SPOTLIGHT_OPACITY,
  });
  if (depthFade) applyDepthFade(spotlightMat, depthFade);
  const spotlightFlare = createEdgeFlare(threeScene, depthFade);
  const spotlightLine = new THREE.LineSegments(spotlightGeo, spotlightMat);
  spotlightLine.layers.enable(BLOOM_LAYER);
  spotlightLine.visible = false;
  threeScene.add(spotlightLine);
  let spotlightPairs: EdgePair[] = [];
  let spotlightRadiusOf: NodeRadiusSource = () => 0;

  /** The spotlight's cones are the spotlight's color at full strength, like the line they continue. */
  const paintSpotlightCones = (spotlightColor: THREE.Color) => {
    for (let i = 0; i < spotlightPairs.length; i += 1) {
      spotlightFlare.setEdgeAlpha(i, 1);
      spotlightFlare.setEndColor(i, 0, spotlightColor.r, spotlightColor.g, spotlightColor.b);
      spotlightFlare.setEndColor(i, 1, spotlightColor.r, spotlightColor.g, spotlightColor.b);
    }
    spotlightFlare.commitColors();
  };

  const clearRings = () => {
    for (const ringLoop of ringLines) {
      threeScene.remove(ringLoop);
      ringLoop.geometry.dispose();
      (ringLoop.material as THREE.LineBasicMaterial).dispose();
    }
    ringLines = [];
    syncedRingCount = 0;
  };

  return {
    syncRings(rings, nextPalette, force) {
      if (!force && syncedRingCount === rings.length) return;
      clearRings();
      syncedRingCount = rings.length;
      // Each orbital shell is outlined by its equator and, more faintly, the two latitude circles that bound the band its items sit in.
      const addLoop = (radius: number, height: number, opacity: number) => {
        const ringGeo = new THREE.BufferGeometry().setFromPoints(createOrbitPathPoints(radius));
        const ringMat = new THREE.LineBasicMaterial({ color: nextPalette.secondaryColor, transparent: true, opacity });
        const ringLoop = new THREE.LineLoop(ringGeo, ringMat);
        ringLoop.position.y = height;
        threeScene.add(ringLoop);
        ringLines.push(ringLoop);
      };
      for (const ring of rings) {
        const shellRadius = ring.radius * 0.045;
        addLoop(shellRadius, 0, RING_EQUATOR_OPACITY);
        const bandRadius = shellRadius * Math.cos(SHELL_MAX_LATITUDE);
        const bandHeight = shellRadius * Math.sin(SHELL_MAX_LATITUDE);
        addLoop(bandRadius, bandHeight, RING_BAND_EDGE_OPACITY);
        addLoop(bandRadius, -bandHeight, RING_BAND_EDGE_OPACITY);
      }
    },

    setNodeColorSource(colorOf) {
      activeEdges.setColorSource(colorOf);
      suggestedEdges.setColorSource(colorOf);
    },

    setNodeRadiusSource(radiusOf) {
      spotlightRadiusOf = radiusOf;
      activeEdges.setRadiusSource(radiusOf);
      suggestedEdges.setRadiusSource(radiusOf);
    },

    refreshEdgeColors() {
      activeEdges.refreshColors();
      suggestedEdges.refreshColors();
    },

    rebuildEdges(edges, positionOf, nextPalette, animate) {
      activeEdges.setBlending(spriteBlendingFor(nextPalette));
      suggestedEdges.setBlending(spriteBlendingFor(nextPalette));
      activeEdges.rebuild(edges.filter((edge) => edge.state !== 'suggested'), positionOf, nextPalette.secondaryColor, animate);
      suggestedEdges.rebuild(edges.filter((edge) => edge.state === 'suggested'), positionOf, nextPalette.primaryColor, animate);
    },

    setSpotlight(edges, positionOf) {
      activeEdges.setDimmed(edges !== null);
      suggestedEdges.setDimmed(edges !== null);
      if (!edges || edges.length === 0) {
        spotlightPairs = [];
        spotlightLine.visible = false;
        spotlightFlare.rebuild(0, [], THREE.NormalBlending, SPOTLIGHT_OPACITY);
        return;
      }
      const segments = collectSegments(edges, positionOf, spotlightRadiusOf, true);
      spotlightPairs = segments.pairs;
      spotlightGeo.setAttribute('position', new THREE.Float32BufferAttribute(segments.positions, 3));
      spotlightGeo.computeBoundingSphere();
      spotlightLine.visible = segments.positions.length > 0;
      spotlightFlare.rebuild(segments.pairs.length, segments.cones, THREE.NormalBlending, SPOTLIGHT_OPACITY);
      paintSpotlightCones(palette.primaryColor);
    },

    stepOpacity(fadeRate) {
      const activeFading = activeEdges.stepOpacity(fadeRate);
      const suggestedFading = suggestedEdges.stepOpacity(fadeRate);
      return activeFading || suggestedFading;
    },

    syncPositions(positionOf) {
      activeEdges.syncPositions(positionOf);
      suggestedEdges.syncPositions(positionOf);
      if (spotlightLine.visible) fillEdgeBuffer(spotlightLine, spotlightPairs, positionOf, spotlightRadiusOf, spotlightFlare.coneBuffer());
    },

    applyTheme(nextPalette) {
      applyEdgeOpacities(nextPalette);
      for (const ringLoop of ringLines) {
        (ringLoop.material as THREE.LineBasicMaterial).color.copy(nextPalette.secondaryColor);
      }
      activeEdges.setBlending(spriteBlendingFor(nextPalette));
      suggestedEdges.setBlending(spriteBlendingFor(nextPalette));
      activeEdges.setColor(nextPalette.secondaryColor);
      suggestedEdges.setColor(nextPalette.primaryColor);
      spotlightMat.color.copy(nextPalette.primaryColor);
      paintSpotlightCones(nextPalette.primaryColor);
    },

    dispose() {
      clearRings();
      activeEdges.clear();
      suggestedEdges.clear();
      threeScene.remove(spotlightLine);
      spotlightGeo.dispose();
      spotlightMat.dispose();
      spotlightFlare.dispose();
    },
  };
}
