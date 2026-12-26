import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { stepNodeMeshEntry, type NodeMeshEntry } from '../constellation3dVisuals';
import { createConstellationOrbMaterial } from '../constellationOrbShader';

function entry(scale: number, targetScale: number): NodeMeshEntry {
  const color = new THREE.Color(0xff0000);
  const mat = createConstellationOrbMaterial({
    baseColor: color, accentColor: color, glowColor: color, glowIntensity: 0, causticStrength: 0, phaseOffset: 0, pulseSpeed: 0,
    opacity: 1, isLightTheme: false, coreColor: color, coreMarkColor: color, coreStrength: 0,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), mat);
  mesh.scale.setScalar(scale);
  return {
    mesh, mat,
    targetPosition: mesh.position.clone(),
    baseScale: 1, baseOpacity: 1, targetOpacity: 1, targetScale, targetHighlightBoost: 0,
    glowSprite: null, warningHalo: null, baseGlowOpacity: 0, pulseSpeed: 0, phaseOffset: 0,
    targetBaseColor: color.clone(), targetAccentColor: color.clone(), targetGlowColor: color.clone(), targetHaloColor: color.clone(),
    glowMix: 0, targetGlowMix: 0, targetHaloOpacity: 0, targetCore: 0, exiting: false,
  } as unknown as NodeMeshEntry;
}

const frame = { dtSec: 0.016, fadeRate: 0.25, posEase: 0.2, isAnimated: false };

describe('node mesh scale changes', () => {
  it('reports a node as moved while its scale eases, so the edges that end on its surface follow', () => {
    const growing = entry(1, 1.16);
    const result = stepNodeMeshEntry(growing, frame);
    expect(result.moved).toBe(true);
    expect(result.animating).toBe(true);
    expect(growing.mesh.scale.x).toBeGreaterThan(1);
  });

  it('reports the final snap to the target scale, and nothing once settled', () => {
    const nearlyThere = entry(1.1599, 1.16);
    expect(stepNodeMeshEntry(nearlyThere, frame).moved).toBe(true);
    expect(nearlyThere.mesh.scale.x).toBe(1.16);
    expect(stepNodeMeshEntry(nearlyThere, frame).moved).toBe(false);
  });
});
