import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createConstellationLines } from '../constellation3dLines';
import { CONE_LENGTH, CONE_MAX_BASE_RADIUS, FLARE_FLOATS_PER_EDGE } from '../constellation3dEdgeGeometry';
import type { ConstellationEdge } from '../constellationScene';
import { ORBITAL_RINGS } from '../constellationNodeModel';
import { SHELL_MAX_LATITUDE } from '../constellationSolarLayout';
import type { ResolvedConstellationPalette } from '../constellation3dVisuals';

const palette = {
  secondaryColor: new THREE.Color(0x888888),
  primaryColor: new THREE.Color(0x0066ff),
} as unknown as ResolvedConstellationPalette;

const positions = new Map<string, THREE.Vector3>([
  ['a', new THREE.Vector3(0, 0, 0)],
  ['b', new THREE.Vector3(1, 0, 0)],
  ['c', new THREE.Vector3(0, 1, 0)],
]);
const positionOf = (id: string) => positions.get(id);

function edge(id: string, fromId: string, toId: string): ConstellationEdge {
  return { id, fromId, toId, state: 'active' } as unknown as ConstellationEdge;
}

/** The ordinary (non-spotlight, non-ring) edge batch currently in the scene. */
function edgeLine(scene: THREE.Scene): THREE.LineSegments | undefined {
  return scene.children.find(
    (child): child is THREE.LineSegments => child instanceof THREE.LineSegments && child.visible && child.geometry.getAttribute('color') !== undefined,
  );
}

function alphas(line: THREE.LineSegments): number[] {
  const arr = line.geometry.getAttribute('color').array as Float32Array;
  const out: number[] = [];
  for (let i = 3; i < arr.length; i += 8) out.push(arr[i]);
  return out;
}

function settle(lines: ReturnType<typeof createConstellationLines>): void {
  for (let i = 0; i < 200 && lines.stepOpacity(0.25); i += 1) { /* step until settled */ }
}

describe('constellation3dLines edge fades', () => {
  it('draws edges fully opaque without animation', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    expect(alphas(edgeLine(scene)!)).toEqual([1]);
  });

  it('fades a new edge in from zero when animating', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    lines.rebuildEdges([edge('e1', 'a', 'b'), edge('e2', 'a', 'c')], positionOf, palette, true);
    expect(alphas(edgeLine(scene)!)).toEqual([1, 0]);
    expect(lines.stepOpacity(0.25)).toBe(true);
    settle(lines);
    expect(alphas(edgeLine(scene)!)).toEqual([1, 1]);
  });

  it('keeps a removed edge while it fades, then drops it from the buffer', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.rebuildEdges([edge('e1', 'a', 'b'), edge('e2', 'a', 'c')], positionOf, palette, false);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, true);
    expect(alphas(edgeLine(scene)!)).toHaveLength(2);
    settle(lines);
    expect(alphas(edgeLine(scene)!)).toEqual([1]);
    expect(lines.stepOpacity(0.25)).toBe(false);
  });

  it('removes edges at once without animation and skips edges with a missing end', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.rebuildEdges([edge('e1', 'a', 'b'), edge('e2', 'a', 'missing')], positionOf, palette, false);
    expect(alphas(edgeLine(scene)!)).toEqual([1]);
    lines.rebuildEdges([], positionOf, palette, false);
    expect(edgeLine(scene)).toBeUndefined();
  });

  it('outlines each orbital shell with its equator and the two band edges, and clears them when the rings go away', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.syncRings(ORBITAL_RINGS, palette, false);
    const loops = scene.children.filter((child): child is THREE.LineLoop => child instanceof THREE.LineLoop);
    expect(loops).toHaveLength(ORBITAL_RINGS.length * 3);

    const innerRadius = ORBITAL_RINGS[0].radius * 0.045;
    const innerLoops = loops.slice(0, 3);
    expect(innerLoops.map((loop) => loop.position.y)).toEqual([0, innerRadius * Math.sin(SHELL_MAX_LATITUDE), -innerRadius * Math.sin(SHELL_MAX_LATITUDE)]);
    const bandPoint = new THREE.Vector3().fromBufferAttribute(innerLoops[1].geometry.getAttribute('position') as THREE.BufferAttribute, 0);
    expect(Math.hypot(bandPoint.x, bandPoint.z)).toBeCloseTo(innerRadius * Math.cos(SHELL_MAX_LATITUDE), 5);

    lines.syncRings(ORBITAL_RINGS, palette, false);
    expect(scene.children.filter((child) => child instanceof THREE.LineLoop)).toHaveLength(ORBITAL_RINGS.length * 3);
    lines.syncRings([], palette, false);
    expect(scene.children.filter((child) => child instanceof THREE.LineLoop)).toHaveLength(0);
  });
});

function endColors(line: THREE.LineSegments): number[][] {
  const arr = line.geometry.getAttribute('color').array as Float32Array;
  const out: number[][] = [];
  for (let i = 0; i < arr.length; i += 4) out.push([arr[i], arr[i + 1], arr[i + 2]]);
  return out;
}

describe('constellation3dLines edge gradients', () => {
  const nodeColors = new Map<string, THREE.Color>([
    ['a', new THREE.Color(0xff0000)],
    ['b', new THREE.Color(0x0000ff)],
  ]);
  const colorOf = (id: string) => nodeColors.get(id);

  it('colors each end of an edge toward its own orb, so the edge runs from one orb color into the other', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeColorSource(colorOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const colors = endColors(edgeLine(scene)!);
    const from = colors[0];
    const to = colors[colors.length - 1];
    expect(from[0]).toBeGreaterThan(from[2]);
    expect(to[2]).toBeGreaterThan(to[0]);
    expect(from).not.toEqual(to);
  });

  it('keeps the edge tint in the mix so active and suggested edges stay distinguishable, and leaves the material white', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeColorSource(colorOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const line = edgeLine(scene)!;
    expect((line.material as THREE.LineBasicMaterial).color.getHex()).toBe(0xffffff);
    const [from] = endColors(line);
    // Not the pure orb color: the secondary tint still contributes to every channel.
    expect(from[1]).toBeGreaterThan(0);
    expect(from[2]).toBeGreaterThan(0);
  });

  it('falls back to the edge tint at an end whose orb has no color', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeColorSource((id) => (id === 'a' ? nodeColors.get('a') : undefined));
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const colors = endColors(edgeLine(scene)!);
    const to = colors[colors.length - 1];
    expect(to[0]).toBeCloseTo(palette.secondaryColor.r, 5);
    expect(to[1]).toBeCloseTo(palette.secondaryColor.g, 5);
    expect(to[2]).toBeCloseTo(palette.secondaryColor.b, 5);
  });

  it('recolors the existing edge ends when the orbs recolor, without rebuilding the buffer', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeColorSource(colorOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const line = edgeLine(scene)!;
    const before = endColors(line)[0];
    nodeColors.get('a')!.set(0x00ff00);
    lines.refreshEdgeColors();
    expect(edgeLine(scene)).toBe(line);
    const after = endColors(line)[0];
    expect(after[1]).toBeGreaterThan(before[1]);
    nodeColors.get('a')!.set(0xff0000);
  });

  it('adds light together on a dark canvas and blends normally on a light one, without writing depth', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    const dark = { ...palette, isLightTheme: false } as unknown as ResolvedConstellationPalette;
    const light = { ...palette, isLightTheme: true } as unknown as ResolvedConstellationPalette;
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, dark, false);
    const material = edgeLine(scene)!.material as THREE.LineBasicMaterial;
    expect(material.blending).toBe(THREE.AdditiveBlending);
    expect(material.depthWrite).toBe(false);
    lines.applyTheme(light);
    expect(material.blending).toBe(THREE.NormalBlending);
    lines.applyTheme(dark);
    expect(material.blending).toBe(THREE.AdditiveBlending);
  });

  it('draws edges more strongly on a light canvas, including when dimmed, and follows a theme change', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    const dark = { ...palette, isLightTheme: false } as unknown as ResolvedConstellationPalette;
    const light = { ...palette, isLightTheme: true } as unknown as ResolvedConstellationPalette;
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, dark, false);
    const material = edgeLine(scene)!.material as THREE.LineBasicMaterial;
    settle(lines);
    const darkOpacity = material.opacity;
    lines.applyTheme(light);
    settle(lines);
    expect(material.opacity).toBeGreaterThan(darkOpacity);
    expect(material.opacity).toBeLessThanOrEqual(0.8);
    lines.applyTheme(dark);
    settle(lines);
    expect(material.opacity).toBeCloseTo(darkOpacity, 6);
  });

  it('keeps the existing fade alphas while recoloring', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeColorSource(colorOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    lines.rebuildEdges([edge('e1', 'a', 'b'), edge('e2', 'a', 'c')], positionOf, palette, true);
    expect(alphas(edgeLine(scene)!)).toEqual([1, 0]);
    lines.refreshEdgeColors();
    expect(alphas(edgeLine(scene)!)).toEqual([1, 0]);
  });
});


function vertexAlphas(line: THREE.LineSegments): number[] {
  const arr = line.geometry.getAttribute('color').array as Float32Array;
  const out: number[] = [];
  for (let i = 3; i < arr.length; i += 4) out.push(arr[i]);
  return out;
}

function vertexPositions(line: THREE.LineSegments): number[][] {
  const arr = line.geometry.getAttribute('position').array as Float32Array;
  const out: number[][] = [];
  for (let i = 0; i < arr.length; i += 3) out.push([arr[i], arr[i + 1], arr[i + 2]]);
  return out;
}

/** The two ends of an edge's filament, as six numbers. */
function endpoints(line: THREE.LineSegments): number[] {
  return Array.from(line.geometry.getAttribute('position').array as Float32Array).slice(0, 6);
}

/** The cones at the ends of the first edge: where each meets the surface, which way it points, its base radius and its length. */
function cones(scene: THREE.Scene): Array<{ base: number[]; axis: number[]; radius: number; length: number }> {
  const mesh = scene.children.find((child): child is THREE.Mesh => child instanceof THREE.Mesh)!;
  const attribute = (name: string) => mesh.geometry.getAttribute(name) as THREE.InterleavedBufferAttribute;
  return [0, 1].map((end) => ({
    base: [attribute('aBase').getX(end), attribute('aBase').getY(end), attribute('aBase').getZ(end)],
    axis: [attribute('aAxis').getX(end), attribute('aAxis').getY(end), attribute('aAxis').getZ(end)],
    radius: attribute('aShape').getX(end),
    length: attribute('aShape').getY(end),
  }));
}

/** How long the cone is for an orb of the given surface distance, when the edge is long enough not to cap it. */
const coneLengthFor = (surface: number) => CONE_LENGTH + surface * 0.04;

describe('constellation3dLines edge ends', () => {
  const radii = new Map<string, number>([['a', 0.2], ['b', 0.3], ['c', 0.5]]);
  const radiusOf = (id: string) => radii.get(id) ?? 0;

  it('meets each orb it joins on its surface, with a cone there, instead of at its center', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const [first, second] = cones(scene);
    expect(first.base).toEqual([expect.closeTo(0.2, 5), 0, 0]);
    expect(first.axis).toEqual([1, 0, 0].map((value) => expect.closeTo(value, 6)));
    expect(second.base).toEqual([expect.closeTo(0.7, 5), 0, 0]);
    expect(second.axis).toEqual([-1, 0, 0].map((value) => expect.closeTo(value, 6)));
  });

  it('starts the filament where each cone ends, so none of it is drawn inside a cone', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const [first, second] = cones(scene);
    const [sx, sy, sz, dx, dy, dz] = endpoints(edgeLine(scene)!);
    expect([sx, sy, sz]).toEqual([expect.closeTo(first.base[0] + first.length, 5), 0, 0]);
    expect([dx, dy, dz]).toEqual([expect.closeTo(second.base[0] - second.length, 5), 0, 0]);
    expect(first.length).toBeGreaterThan(0);
  });

  it('follows the line between the centers in any direction', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.rebuildEdges([edge('e1', 'a', 'c')], positionOf, palette, false);
    const [first, second] = cones(scene);
    expect(first.base[0]).toBeCloseTo(0, 5);
    expect(first.base[1]).toBeCloseTo(0.2, 5);
    expect(second.base[0]).toBeCloseTo(0, 5);
    expect(second.base[1]).toBeCloseTo(0.5, 5);
  });

  it('collapses an edge between orbs that touch or overlap to the midpoint, with no cones, so nothing is drawn inside them', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource((id) => (id === 'a' || id === 'b' ? 0.6 : 0));
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const [sx, , , dx] = endpoints(edgeLine(scene)!);
    expect(sx).toBeCloseTo(0.5, 5);
    expect(dx).toBeCloseTo(0.5, 5);
    for (const cone of cones(scene)) {
      expect(cone.radius).toBe(0);
      expect(cone.length).toBe(0);
    }
  });

  it('keeps meeting the surfaces as the orbs glide, moving the cones with them', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    const moving = new Map(positions);
    moving.set('b', new THREE.Vector3(2, 0, 0));
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    lines.syncPositions((id) => moving.get(id));
    const [first, second] = cones(scene);
    expect(first.base[0]).toBeCloseTo(0.2, 5);
    expect(second.base[0]).toBeCloseTo(1.7, 5);
  });

  it('starts the spotlight where the cones end too, so it does not run through them', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.setSpotlight([edge('e1', 'a', 'b')], positionOf);
    const spotlight = scene.children.find((child): child is THREE.LineSegments => child instanceof THREE.LineSegments && child.geometry.getAttribute('color') === undefined && child.visible)!;
    const [sx, , , dx] = endpoints(spotlight);
    expect(sx).toBeCloseTo(0.2 + coneLengthFor(0.2), 5);
    expect(dx).toBeCloseTo(0.7 - coneLengthFor(0.3), 5);
  });

  it('puts the cones at the centers when no radius source is given, so the filament starts one cone length in', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const [sx, , , dx] = endpoints(edgeLine(scene)!);
    expect(sx).toBeCloseTo(CONE_LENGTH, 5);
    expect(dx).toBeCloseTo(1 - CONE_LENGTH, 5);
  });
});

describe('constellation3dLines edge cones', () => {
  const radiusOf = (id: string) => (id === 'a' || id === 'b' ? 0.2 : 0);
  const far = new Map<string, THREE.Vector3>([
    ['a', new THREE.Vector3(0, 0, 0)],
    ['b', new THREE.Vector3(10, 0, 0)],
    ['n', new THREE.Vector3(0.5, 0, 0)],
  ]);
  const farPositionOf = (id: string) => far.get(id);

  it('draws each edge as one two-vertex filament and one cone at each orb, in a single mesh', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.rebuildEdges([edge('e1', 'a', 'b'), edge('e2', 'a', 'n')], farPositionOf, palette, false);
    expect(edgeLine(scene)!.geometry.getAttribute('position').count).toBe(4);
    const mesh = scene.children.find((child): child is THREE.Mesh => child instanceof THREE.Mesh)!;
    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(4);
    expect(scene.children.filter((child) => child instanceof THREE.Mesh)).toHaveLength(1);
  });

  it('keeps the filament at the edge brightness the whole way, with the cones carrying the brighter end', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const line = edgeLine(scene)!;
    expect((line.material as THREE.LineBasicMaterial).opacity).toBeCloseTo(0.3, 6);
    expect(vertexAlphas(line)).toEqual([1, 1]);
  });

  it('makes each cone as long as a set distance plus a little for a bigger orb, and thin', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], farPositionOf, palette, false);
    for (const cone of cones(scene)) {
      expect(cone.length).toBeCloseTo(coneLengthFor(0.2), 5);
      expect(cone.radius).toBeGreaterThan(0);
      expect(cone.radius).toBeLessThanOrEqual(CONE_MAX_BASE_RADIUS);
      expect(cone.radius).toBeLessThan(cone.length);
    }
  });

  it('caps a large orb cone width so a hub does not grow a wide skirt', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource((id) => (id === 'a' ? 8 : 0.2));
    const wide = new Map<string, THREE.Vector3>([['a', new THREE.Vector3(0, 0, 0)], ['b', new THREE.Vector3(40, 0, 0)]]);
    lines.rebuildEdges([edge('e1', 'a', 'b')], (id) => wide.get(id), palette, false);
    expect(cones(scene)[0].radius).toBeCloseTo(CONE_MAX_BASE_RADIUS, 5);
  });

  it('caps a cone at 45 percent of a short edge so the two cones never cross', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.rebuildEdges([edge('e1', 'a', 'n')], farPositionOf, palette, false);
    const visible = 0.5 - 0.2;
    expect(cones(scene)[0].length).toBeCloseTo(visible * 0.45, 5);
    const [sx, , , dx] = endpoints(edgeLine(scene)!);
    expect(sx).toBeLessThan(dx);
  });

  it('colors each cone like the end of the filament it continues', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeColorSource((id) => (id === 'a' ? new THREE.Color(0xff0000) : new THREE.Color(0x0000ff)));
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    const mesh = scene.children.find((child): child is THREE.Mesh => child instanceof THREE.Mesh)!;
    const color = mesh.geometry.getAttribute('aColor').array as Float32Array;
    const [fromEnd, toEnd] = endColors(edgeLine(scene)!);
    expect(Array.from(color.slice(0, 3))).toEqual(fromEnd.map((value) => expect.closeTo(value, 5)));
    expect(Array.from(color.slice(4, 7))).toEqual(toEnd.map((value) => expect.closeTo(value, 5)));
  });

  it('fades the cones with their edge', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.rebuildEdges([edge('e1', 'a', 'b')], positionOf, palette, false);
    lines.rebuildEdges([edge('e1', 'a', 'b'), edge('e2', 'a', 'c')], positionOf, palette, true);
    const mesh = scene.children.find((child): child is THREE.Mesh => child instanceof THREE.Mesh)!;
    const color = mesh.geometry.getAttribute('aColor').array as Float32Array;
    // Instances 0 and 1 belong to the first edge, 2 and 3 to the new one, which has not faded in yet.
    expect([color[3], color[7], color[11], color[15]]).toEqual([1, 1, 0, 0]);
  });

  it('ends the spotlight edges in cones of their own, at full strength in the spotlight color', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setSpotlight([edge('e1', 'a', 'b')], positionOf);
    const spotlight = scene.children.find((child): child is THREE.LineSegments => child instanceof THREE.LineSegments && child.geometry.getAttribute('color') === undefined && child.visible)!;
    expect(spotlight.geometry.getAttribute('position').count).toBe(2);
    const mesh = scene.children.find((child): child is THREE.Mesh => child instanceof THREE.Mesh)!;
    const color = mesh.geometry.getAttribute('aColor').array as Float32Array;
    expect([color[3], color[7]]).toEqual([1, 1]);
    expect([color[0], color[1], color[2]]).toEqual([
      expect.closeTo(palette.primaryColor.r, 5),
      expect.closeTo(palette.primaryColor.g, 5),
      expect.closeTo(palette.primaryColor.b, 5),
    ]);
    expect((mesh.material as THREE.ShaderMaterial).uniforms.uOpacity.value).toBeCloseTo(0.92, 5);
    expect((mesh.material as THREE.ShaderMaterial).blending).toBe(THREE.NormalBlending);
  });

  it('removes the spotlight cones when the spotlight clears', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setSpotlight([edge('e1', 'a', 'b')], positionOf);
    lines.setSpotlight(null, positionOf);
    const mesh = scene.children.find((child): child is THREE.Mesh => child instanceof THREE.Mesh);
    expect(mesh === undefined || mesh.visible === false).toBe(true);
  });

  it('follows gliding orbs, keeping the cone data and the filament together', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource(radiusOf);
    lines.rebuildEdges([edge('e1', 'a', 'b')], farPositionOf, palette, false);
    const moved = new Map(far);
    moved.set('b', new THREE.Vector3(20, 0, 0));
    lines.syncPositions((id) => moved.get(id));
    const [, second] = cones(scene);
    expect(second.base[0]).toBeCloseTo(19.8, 5);
    expect(vertexPositions(edgeLine(scene)!)[1][0]).toBeCloseTo(19.8 - second.length, 5);
    expect(FLARE_FLOATS_PER_EDGE).toBe(16);
  });
});
