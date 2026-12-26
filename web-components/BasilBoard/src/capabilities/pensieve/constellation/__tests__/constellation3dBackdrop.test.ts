import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createConstellationBackdrop, createDustLayout } from '../constellation3dBackdrop';
import { glowFalloffAlpha } from '../constellation3dGeometry';
import type { ResolvedConstellationPalette } from '../constellation3dVisuals';

function paletteFor(isLightTheme: boolean): ResolvedConstellationPalette {
  return {
    bgColor: new THREE.Color(isLightTheme ? 0xffffff : 0x0d1833),
    primaryColor: new THREE.Color(0x0066ff),
    secondaryColor: new THREE.Color(0x888888),
    isLightTheme,
  } as unknown as ResolvedConstellationPalette;
}

function dustOf(scene: THREE.Scene): THREE.Points | undefined {
  return scene.children.find((child): child is THREE.Points => child instanceof THREE.Points);
}

describe('glow falloff', () => {
  it('is brightest at the center, falls smoothly outward, and is exactly zero at and beyond the edge', () => {
    let previous = glowFalloffAlpha(0);
    expect(previous).toBeGreaterThan(0.5);
    expect(previous).toBeLessThanOrEqual(1);
    for (let step = 1; step <= 100; step += 1) {
      const alpha = glowFalloffAlpha(step / 100);
      expect(alpha).toBeLessThanOrEqual(previous + 1e-9);
      previous = alpha;
    }
    expect(glowFalloffAlpha(1)).toBe(0);
    expect(glowFalloffAlpha(1.4)).toBe(0);
  });

  it('keeps a long tail: the glow at mid radius is still visibly lit', () => {
    expect(glowFalloffAlpha(0.5)).toBeGreaterThan(0.1);
    expect(glowFalloffAlpha(0.5)).toBeLessThan(glowFalloffAlpha(0.2));
  });
});

describe('dust layout', () => {
  it('places every speck between the two radii and gives every speck a dimness in range', () => {
    const { positions, dimness } = createDustLayout(500, 18, 260, 7);
    expect(dimness).toHaveLength(500);
    for (let i = 0; i < 500; i += 1) {
      const radius = Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
      expect(radius).toBeGreaterThanOrEqual(18 - 1e-3);
      expect(radius).toBeLessThanOrEqual(260 + 1e-3);
      expect(dimness[i]).toBeGreaterThan(0);
      expect(dimness[i]).toBeLessThanOrEqual(1);
    }
  });

  it('is the same on every call with the same seed and different with another seed', () => {
    const a = createDustLayout(50, 18, 260, 7);
    const b = createDustLayout(50, 18, 260, 7);
    const c = createDustLayout(50, 18, 260, 8);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(Array.from(a.positions)).not.toEqual(Array.from(c.positions));
  });
});

describe('constellation backdrop', () => {
  it('keeps dust on both themes, adding light on a dark one and drawing ink-colored specks on a light one, switching in place', () => {
    const scene = new THREE.Scene();
    const backdrop = createConstellationBackdrop(scene, paletteFor(false));
    const dust = dustOf(scene)!;
    expect(dust).toBeDefined();
    expect(dust.visible).toBe(true);
    expect(dust.frustumCulled).toBe(false);
    expect((dust.material as THREE.PointsMaterial).blending).toBe(THREE.AdditiveBlending);
    backdrop.applyTheme(paletteFor(true));
    expect(dustOf(scene)).toBe(dust);
    expect(dust.visible).toBe(true);
    expect((dust.material as THREE.PointsMaterial).blending).toBe(THREE.NormalBlending);
    backdrop.applyTheme(paletteFor(false));
    expect(dust.visible).toBe(true);
    expect((dust.material as THREE.PointsMaterial).blending).toBe(THREE.AdditiveBlending);
  });

  it('writes a positive alpha for every speck and tints it from the primary color on a dark theme', () => {
    const scene = new THREE.Scene();
    createConstellationBackdrop(scene, paletteFor(false));
    const colors = dustOf(scene)!.geometry.getAttribute('color') as THREE.BufferAttribute;
    expect(colors.itemSize).toBe(4);
    for (let i = 0; i < colors.count; i += 1) {
      expect(colors.getW(i)).toBeGreaterThan(0);
      expect(colors.getZ(i)).toBeGreaterThanOrEqual(colors.getX(i));
    }
  });

  it('removes the dust and clears the background when disposed', () => {
    const scene = new THREE.Scene();
    const backdrop = createConstellationBackdrop(scene, paletteFor(false));
    backdrop.dispose();
    expect(dustOf(scene)).toBeUndefined();
    expect(scene.background).toBeNull();
  });
});
