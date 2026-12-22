import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createConstellationLines } from '../constellation3dLines';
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
