import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { computeOrbVisuals, type ResolvedConstellationPalette } from '../constellation3dVisuals';
import type { ConstellationNode } from '../constellationScene';

const PURPLE = new THREE.Color('#7c3aed');
const LAVENDER = new THREE.Color('#ddd6fe');

const palette = {
  isLightTheme: false,
  bgColor: new THREE.Color('#0d1833'),
  primaryColor: new THREE.Color('#3366ff'),
  secondaryColor: new THREE.Color('#99aabb'),
  warningColor: new THREE.Color('#f59e0b'),
  processingAccent: LAVENDER,
  processingBase: PURPLE,
  ruleColorMap: {},
} as unknown as ResolvedConstellationPalette;

function node(overrides: Partial<ConstellationNode>): ConstellationNode {
  return {
    id: 'n',
    entityType: 'agent_task',
    workState: 'in_progress',
    waitingOnUser: false,
    severityNum: null,
    priorityNum: null,
    pendingAgentAction: false,
    isFocal: false,
    isFinished: false,
    form: 'task',
    tone: 'active',
    radius: 14,
    ...overrides,
  } as unknown as ConstellationNode;
}

const options = { hasGlowTexture: true, prefersReducedMotion: false };

describe('running task glow in the 3D map', () => {
  it('glows a running agent task in the status bubble purple, with a ring of the same color', () => {
    const visuals = computeOrbVisuals(node({}), palette, options);
    expect(visuals.needsGlowSprite).toBe(true);
    expect(visuals.glowColor.getHexString()).toBe(PURPLE.getHexString());
    expect(visuals.needsWarningHalo).toBe(true);
    expect(visuals.haloColor.getHexString()).toBe(PURPLE.getHexString());
    expect(visuals.pulseSpeed).toBeGreaterThan(0);
  });

  it('does not pulse for reduced motion', () => {
    expect(computeOrbVisuals(node({}), palette, { ...options, prefersReducedMotion: true }).pulseSpeed).toBe(0);
  });

  it('adds no glow to a finished task or to an item that is not a task', () => {
    for (const quiet of [node({ workState: 'done', isFinished: true }), node({ entityType: 'todo' })]) {
      const visuals = computeOrbVisuals(quiet, palette, options);
      expect(visuals.needsGlowSprite).toBe(false);
      expect(visuals.needsWarningHalo).toBe(false);
    }
  });
});
