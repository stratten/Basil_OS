import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createDepthFadeUniforms, depthFadeAmountAt } from '../constellation3dDepthFade';
import { createConstellationLabelLayer } from '../constellation3dLabels';
import type { ConstellationNode } from '../constellationScene';
import type { ResolvedConstellationPalette } from '../constellation3dVisuals';

interface DrawnLabel { alpha: number; scale: number }

function fakeCanvas(drawn: Map<string, DrawnLabel>) {
  const state = { globalAlpha: 1, scale: 1 };
  const ctx = new Proxy(state as Record<string, unknown>, {
    get(target, key: string) {
      if (key === 'measureText') return (text: string) => ({ width: text.length * 6 });
      if (key === 'scale') return (factor: number) => { state.scale = factor; };
      if (key === 'save') return () => { state.scale = 1; };
      if (key === 'fillText') return (text: string) => { drawn.set(text, { alpha: state.globalAlpha, scale: state.scale }); };
      if (key in target) return target[key];
      return () => undefined;
    },
    set(target, key: string, value) {
      target[key] = value;
      return true;
    },
  });
  return { getContext: () => ctx, width: 800, height: 600 } as unknown as HTMLCanvasElement;
}

const palette = {
  labelFontSizePx: 12,
  labelFont: '12px sans-serif',
  labelBgFill: 'black',
  labelPinnedFill: 'black',
  labelBorderStroke: 'white',
  labelActiveBorderStroke: 'white',
  labelTextFill: 'white',
} as unknown as ResolvedConstellationPalette;

function node(id: string, name: string, x: number, z: number): ConstellationNode {
  return { id, displayName: name, x3d: x, y3d: 0, z3d: z, radius: 20, degree: 1, tone: 'leaf', isFocal: false, nextFollowUpMs: null, unread: false } as unknown as ConstellationNode;
}

describe('depth fade amount', () => {
  it('is zero at and in front of the focus, and reaches the full strength a full range behind it', () => {
    const uniforms = createDepthFadeUniforms();
    uniforms.uDepthFocus.value = 30;
    expect(depthFadeAmountAt(uniforms, 10)).toBe(0);
    expect(depthFadeAmountAt(uniforms, 30)).toBe(0);
    expect(depthFadeAmountAt(uniforms, 30 + uniforms.uDepthFadeRange.value)).toBeCloseTo(uniforms.uDepthFadeStrength.value, 6);
    expect(depthFadeAmountAt(uniforms, 500)).toBeCloseTo(uniforms.uDepthFadeStrength.value, 6);
    expect(depthFadeAmountAt(uniforms, 45)).toBeGreaterThan(0);
    expect(depthFadeAmountAt(uniforms, 45)).toBeLessThan(uniforms.uDepthFadeStrength.value);
  });
});

describe('label depth fade', () => {
  const camera = new THREE.PerspectiveCamera(42, 800 / 600, 0.5, 20000);
  camera.position.set(0, 0, 30);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);

  function draw(depthFade: ReturnType<typeof createDepthFadeUniforms> | undefined, hoveredId: string | null = null): Map<string, DrawnLabel> {
    const drawn = new Map<string, DrawnLabel>();
    const layer = createConstellationLabelLayer(fakeCanvas(drawn), true);
    const nodes = [node('near', 'Near item', -5, 10), node('far', 'Far item', 5, -40)];
    layer.rebuildMetrics(nodes, palette);
    layer.render({
      nodes, camera, viewportW: 800, viewportH: 600, selectedId: null, hoveredId, dtSec: 0.016, palette,
      objectFor: () => undefined, depthFade,
    });
    return drawn;
  }

  it('keeps an ordinary label in front of the focus as translucent as labels have always been, and fades one far behind it further', () => {
    const uniforms = createDepthFadeUniforms();
    uniforms.uDepthFocus.value = 30;
    const drawn = draw(uniforms);
    expect(drawn.get('Near item')!.alpha).toBeCloseTo(0.62, 6);
    const far = drawn.get('Far item')!.alpha;
    expect(far).toBeLessThan(0.4);
    expect(far).toBeGreaterThanOrEqual(0.3);
  });

  it('draws a label far behind the focus smaller, and one in front of it at full size', () => {
    const uniforms = createDepthFadeUniforms();
    uniforms.uDepthFocus.value = 30;
    const drawn = draw(uniforms);
    expect(drawn.get('Near item')!.scale).toBe(1);
    const farScale = drawn.get('Far item')!.scale;
    expect(farScale).toBeLessThan(0.8);
    expect(farScale).toBeGreaterThanOrEqual(0.68);
  });

  it('keeps a hovered label full size and fully opaque however far back it is', () => {
    const uniforms = createDepthFadeUniforms();
    uniforms.uDepthFocus.value = 30;
    const drawn = draw(uniforms, 'far');
    expect(drawn.get('Far item')!.scale).toBe(1);
    expect(drawn.get('Far item')!.alpha).toBe(1);
  });

  it('keeps the earlier flat screen-depth fade and full size when no fade values are given', () => {
    const drawn = draw(undefined);
    expect(drawn.get('Near item')!.alpha).toBeGreaterThanOrEqual(0.5);
    expect(drawn.get('Near item')!.alpha).toBeLessThanOrEqual(1);
    expect(drawn.get('Far item')!.scale).toBe(1);
  });
});
