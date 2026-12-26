import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FLARE_FLOATS_PER_END, writeEdge } from '../constellation3dEdgeGeometry';
import { createEdgeFlare } from '../constellation3dEdgeFlare';
import { orbSurfaceDistance, roundedBoxSurfaceDistance, TODO_BOX_HALF_EXTENT } from '../constellation3dSurface';
import { createConstellationLines } from '../constellation3dLines';
import type { ConstellationEdge } from '../constellationScene';
import type { ResolvedConstellationPalette } from '../constellation3dVisuals';

describe('edge cone data', () => {
  const src = new THREE.Vector3(0, 0, 0);
  const dst = new THREE.Vector3(20, 0, 0);
  const sphereOf = (radius: number) => () => radius;

  function write(surfaceOf: (id: string, x: number, y: number, z: number) => number, to = dst) {
    const filament: number[] = [];
    const cones: number[] = [];
    writeEdge(filament, 0, src, to, 'a', 'b', surfaceOf, cones, 0);
    return { filament, cones };
  }

  it('describes each cone with its contact point, its direction away from the orb, its base radius and its length', () => {
    const { cones } = write(sphereOf(1));
    expect(cones).toHaveLength(FLARE_FLOATS_PER_END * 2);
    expect(cones.slice(0, 6)).toEqual([1, 0, 0, 1, 0, 0].map((value) => expect.closeTo(value, 6)));
    expect(cones.slice(FLARE_FLOATS_PER_END, FLARE_FLOATS_PER_END + 6)).toEqual([19, 0, 0, -1, 0, 0].map((value) => expect.closeTo(value, 6)));
    expect(cones[6]).toBeGreaterThan(0);
    expect(cones[7]).toBeGreaterThan(0);
  });

  it('starts the filament exactly at the tip of each cone', () => {
    const { filament, cones } = write(sphereOf(1));
    expect(filament[0]).toBeCloseTo(cones[0] + cones[7], 6);
    expect(filament[3]).toBeCloseTo(cones[FLARE_FLOATS_PER_END] - cones[FLARE_FLOATS_PER_END + 7], 6);
  });

  it('keeps a cone much shorter than the edge, hugging the surface', () => {
    const { cones } = write(sphereOf(1));
    expect(cones[7]).toBeLessThan(0.3);
    expect(cones[6]).toBeLessThan(0.15);
  });

  it('draws nothing where the orbs touch', () => {
    const { filament, cones } = write(sphereOf(1), new THREE.Vector3(1.5, 0, 0));
    expect(filament[0]).toBeCloseTo(0.75, 6);
    expect(filament[3]).toBeCloseTo(0.75, 6);
    expect(cones[6]).toBe(0);
    expect(cones[7]).toBe(0);
  });
});

describe('edge cone mesh', () => {
  it('draws one instanced mesh with two cones per edge that is not depth-written and not culled', () => {
    const scene = new THREE.Scene();
    const flare = createEdgeFlare(scene);
    const cones: number[] = [];
    writeEdge([], 0, new THREE.Vector3(0, 0, 0), new THREE.Vector3(20, 0, 0), 'a', 'b', () => 1, cones, 0);
    flare.rebuild(1, cones, THREE.AdditiveBlending, 0.5);
    const mesh = scene.children[0] as THREE.Mesh;
    const material = mesh.material as THREE.ShaderMaterial;
    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(2);
    expect(material.blending).toBe(THREE.AdditiveBlending);
    expect(material.depthWrite).toBe(false);
    expect(mesh.frustumCulled).toBe(false);
    expect(material.uniforms.uOpacity.value).toBe(0.5);
    flare.setOpacity(0.2);
    expect(material.uniforms.uOpacity.value).toBe(0.2);
    flare.setEdgeAlpha(0, 0.4);
    flare.setEndColor(0, 1, 0, 1, 0);
    flare.commitColors();
    const color = mesh.geometry.getAttribute('aColor').array as Float32Array;
    expect([color[3], color[7]]).toEqual([expect.closeTo(0.4, 6), expect.closeTo(0.4, 6)]);
    expect(Array.from(color.slice(4, 7))).toEqual([0, 1, 0]);
    flare.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('removes the mesh when there are no edges', () => {
    const scene = new THREE.Scene();
    const flare = createEdgeFlare(scene);
    flare.rebuild(0, [], THREE.NormalBlending, 1);
    expect(scene.children).toHaveLength(0);
  });
});

describe('orb surface distance', () => {
  it('is the orb scale for a sphere in any direction', () => {
    expect(orbSurfaceDistance('orb', 2.5, 0, 1, 0)).toBe(2.5);
    expect(orbSurfaceDistance('step', 2.5, 0.6, 0, 0.8)).toBe(2.5);
  });

  it('reaches the flat face of a rounded cube at its half-width, straight on', () => {
    expect(roundedBoxSurfaceDistance(1, 0, 0)).toBeCloseTo(TODO_BOX_HALF_EXTENT, 3);
    expect(roundedBoxSurfaceDistance(0, 0, -1)).toBeCloseTo(TODO_BOX_HALF_EXTENT, 3);
  });

  it('reaches a rounded corner of the cube inside the sharp corner and beyond the faces', () => {
    const corner = Math.sqrt(1 / 3);
    const distance = roundedBoxSurfaceDistance(corner, corner, corner);
    expect(distance).toBeGreaterThan(TODO_BOX_HALF_EXTENT);
    expect(distance).toBeLessThan(TODO_BOX_HALF_EXTENT * Math.sqrt(3));
  });

  it('scales a cube with the orb', () => {
    expect(orbSurfaceDistance('todo', 3, 1, 0, 0)).toBeCloseTo(3 * TODO_BOX_HALF_EXTENT, 2);
  });

  it('puts an edge on the face of a cube, not out at the radius a sphere would have', () => {
    const palette = { secondaryColor: new THREE.Color(0x888888), primaryColor: new THREE.Color(0x0066ff) } as unknown as ResolvedConstellationPalette;
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette);
    lines.setNodeRadiusSource((id, x, y, z) => (id === 'a' ? orbSurfaceDistance('todo', 2, x, y, z) : 0));
    const positions = new Map([['a', new THREE.Vector3(0, 0, 0)], ['b', new THREE.Vector3(20, 0, 0)]]);
    lines.rebuildEdges([{ id: 'e', fromId: 'a', toId: 'b', state: 'active' } as unknown as ConstellationEdge], (id) => positions.get(id), palette, false);
    const mesh = scene.children.find((child): child is THREE.Mesh => child instanceof THREE.Mesh)!;
    expect((mesh.geometry.getAttribute('aBase') as THREE.InterleavedBufferAttribute).getX(0)).toBeCloseTo(2 * TODO_BOX_HALF_EXTENT, 2);
  });
});
