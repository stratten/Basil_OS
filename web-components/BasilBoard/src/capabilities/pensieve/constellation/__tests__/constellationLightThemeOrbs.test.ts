import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BLOOM_LAYER } from '../constellation3dBloom';
import { createConstellationGeometrySet } from '../constellation3dGeometry';
import {
  applyNodeThemeColors,
  beginNodeMeshExit,
  computeOrbVisuals,
  createNodeMeshEntry,
  disposeNodeMeshEntry,
  stepNodeMeshEntry,
  type NodeMeshResources,
  type ResolvedConstellationPalette,
} from '../constellation3dVisuals';
import type { ConstellationNode } from '../constellationScene';

function paletteFor(isLightTheme: boolean): ResolvedConstellationPalette {
  return {
    isLightTheme,
    bgColor: new THREE.Color(isLightTheme ? '#fffffe' : '#0d1833'),
    primaryColor: new THREE.Color('#3366ff'),
    secondaryColor: new THREE.Color('#99aabb'),
    warningColor: new THREE.Color('#f59e0b'),
    processingAccent: new THREE.Color('#ddd6fe'),
    processingBase: new THREE.Color('#7c3aed'),
    ruleColorMap: {},
  } as unknown as ResolvedConstellationPalette;
}

const node = {
  id: 'n',
  entityType: 'todo',
  workState: 'open',
  waitingOnUser: false,
  severityNum: null,
  priorityNum: null,
  pendingAgentAction: false,
  isFocal: false,
  isFinished: false,
  form: 'sphere',
  tone: 'active',
  radius: 14,
  x3d: 1,
  y3d: 2,
  z3d: 3,
} as unknown as ConstellationNode;

function build(palette: ResolvedConstellationPalette) {
  const threeScene = new THREE.Scene();
  const resources: NodeMeshResources = {
    threeScene,
    camera: new THREE.PerspectiveCamera(),
    geometry: createConstellationGeometrySet(),
    glowTexture: new THREE.Texture(),
  };
  const visuals = computeOrbVisuals(node, palette, { hasGlowTexture: true, prefersReducedMotion: false });
  const entry = createNodeMeshEntry(node, visuals, palette, resources, { animateEntrance: false, phaseOffset: 0 });
  return { threeScene, entry, visuals };
}

const frame = { dtSec: 0.016, fadeRate: 0.5, posEase: 0.5, isAnimated: false };

describe('orbs in the bloom', () => {
  it('draws every orb into the bloom pass as well as the normal one, on both kinds of theme, but not its shadow', () => {
    for (const light of [false, true]) {
      const { entry } = build(paletteFor(light));
      expect(entry.mesh.layers.isEnabled(BLOOM_LAYER)).toBe(true);
      expect(entry.mesh.layers.isEnabled(0)).toBe(true);
      expect(entry.shadow!.layers.isEnabled(BLOOM_LAYER)).toBe(false);
    }
  });
});

describe('light theme orb shadows', () => {
  it('gives every orb a shadow that is shown on a light theme and hidden on a dark one', () => {
    expect(build(paletteFor(true)).entry.shadow!.visible).toBe(true);
    expect(build(paletteFor(false)).entry.shadow!.visible).toBe(false);
  });

  it('shows and hides the shadow when the theme changes, without rebuilding the orb', () => {
    const { entry, visuals } = build(paletteFor(false));
    const shadow = entry.shadow!;
    applyNodeThemeColors(entry, visuals, paletteFor(true));
    expect(entry.shadow).toBe(shadow);
    expect(shadow.visible).toBe(true);
    applyNodeThemeColors(entry, visuals, paletteFor(false));
    expect(shadow.visible).toBe(false);
  });

  it('rides on the orb mesh, so it follows the orb and does not enter the scene on its own', () => {
    const { threeScene, entry } = build(paletteFor(true));
    expect(entry.shadow!.parent).toBe(entry.mesh);
    expect(threeScene.children).not.toContain(entry.shadow);
    expect((entry.shadow!.material as THREE.SpriteMaterial).depthWrite).toBe(false);
  });

  it('fades out with the orb as it departs', () => {
    const { entry } = build(paletteFor(true));
    const material = entry.shadow!.material as THREE.SpriteMaterial;
    stepNodeMeshEntry(entry, frame);
    const full = material.opacity;
    expect(full).toBeGreaterThan(0);
    beginNodeMeshExit(entry);
    for (let i = 0; i < 40; i += 1) stepNodeMeshEntry(entry, frame);
    expect(material.opacity).toBeLessThan(full * 0.1);
  });

  it('removes the shadow and frees its material when the orb is disposed', () => {
    const { threeScene, entry } = build(paletteFor(true));
    const shadow = entry.shadow!;
    let disposed = false;
    shadow.material.addEventListener('dispose', () => {
      disposed = true;
    });
    disposeNodeMeshEntry(entry, threeScene);
    expect(disposed).toBe(true);
    expect(shadow.parent).toBeNull();
    expect(entry.shadow).toBeNull();
  });
});
