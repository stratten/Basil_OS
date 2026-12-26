import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { BLOOM_LAYER, createConstellationBloom, orbBloomGain } from '../constellation3dBloom';
import {
  applyDepthFade,
  createDepthFadeUniforms,
  setDepthFadeBackground,
  updateDepthFadeFocus,
} from '../constellation3dDepthFade';
import { createConstellationLines } from '../constellation3dLines';
import { createConstellationOrbMaterial } from '../constellationOrbShader';
import { loadBloomEnabled, saveBloomEnabled } from '../constellationBloomPref';
import type { ResolvedConstellationPalette } from '../constellation3dVisuals';

const palette = {
  secondaryColor: new THREE.Color(0x888888),
  primaryColor: new THREE.Color(0x0066ff),
  isLightTheme: false,
} as unknown as ResolvedConstellationPalette;

function orbOptions(depthFade?: ReturnType<typeof createDepthFadeUniforms>) {
  return {
    baseColor: new THREE.Color(0xff0000),
    accentColor: new THREE.Color(0xff8888),
    glowColor: new THREE.Color(0xff0000),
    glowIntensity: 0.5,
    causticStrength: 0.2,
    phaseOffset: 0,
    pulseSpeed: 0,
    opacity: 1,
    isLightTheme: false,
    coreColor: new THREE.Color(0xffcc00),
    coreMarkColor: new THREE.Color(0x000000),
    coreStrength: 0,
    depthFade,
  };
}

describe('depth fade', () => {
  it('points the fade at the camera distance from its orbit point', () => {
    const uniforms = createDepthFadeUniforms();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 40);
    updateDepthFadeFocus(uniforms, camera, new THREE.Vector3(0, 0, 10));
    expect(uniforms.uDepthFocus.value).toBeCloseTo(30, 6);
  });

  it('fades toward the background as it is displayed, not its linear working value', () => {
    const uniforms = createDepthFadeUniforms();
    setDepthFadeBackground(uniforms, new THREE.Color(0x336699));
    const faded = uniforms.uDepthFadeColor.value;
    expect(faded.r).toBeCloseTo(0x33 / 255, 2);
    expect(faded.g).toBeCloseTo(0x66 / 255, 2);
    expect(faded.b).toBeCloseTo(0x99 / 255, 2);
  });

  it('gives every orb the same uniform objects, so one update reaches them all', () => {
    const uniforms = createDepthFadeUniforms();
    const first = createConstellationOrbMaterial(orbOptions(uniforms));
    const second = createConstellationOrbMaterial(orbOptions(uniforms));
    expect(first.uniforms.uDepthFocus).toBe(uniforms.uDepthFocus);
    expect(second.uniforms.uDepthFocus).toBe(uniforms.uDepthFocus);
    uniforms.uDepthFocus.value = 12;
    expect(first.uniforms.uDepthFocus.value).toBe(12);
    expect(second.uniforms.uDepthFadeColor.value).toBe(uniforms.uDepthFadeColor.value);
  });

  it('leaves an orb built without shared fade values unfaded', () => {
    const material = createConstellationOrbMaterial(orbOptions());
    expect(material.uniforms.uDepthFadeStrength.value).toBe(0);
  });

  it('patches a material so its opacity is scaled by distance, and shares the uniforms', () => {
    const uniforms = createDepthFadeUniforms();
    const material = new THREE.LineBasicMaterial();
    applyDepthFade(material, uniforms);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\nvoid main() {\n  #include <fog_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n  #include <opaque_fragment>\n}',
    };
    material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as unknown as THREE.WebGLRenderer);
    expect(shader.uniforms.uDepthFocus).toBe(uniforms.uDepthFocus);
    expect(shader.vertexShader).toContain('vDepthFade = 1.0 - depthFadeAmount(-mvPosition.z);');
    expect(shader.vertexShader).toContain('varying float vDepthFade;');
    expect(shader.fragmentShader).toContain('diffuseColor.a *= vDepthFade;');
    expect(shader.fragmentShader.indexOf('diffuseColor.a *= vDepthFade;')).toBeLessThan(shader.fragmentShader.indexOf('#include <opaque_fragment>'));
    expect(material.customProgramCacheKey()).toBe('constellation-depth-fade');
  });
});

describe('bloom layer', () => {
  it('draws the edges into the bloom pass as well as the normal one', () => {
    const scene = new THREE.Scene();
    const lines = createConstellationLines(scene, palette, createDepthFadeUniforms());
    const positions = new Map([
      ['a', new THREE.Vector3(0, 0, 0)],
      ['b', new THREE.Vector3(1, 0, 0)],
    ]);
    lines.rebuildEdges([{ id: 'e', fromId: 'a', toId: 'b', state: 'active' } as never], (id) => positions.get(id), palette, false);
    const edges = scene.children.filter((child): child is THREE.LineSegments => child instanceof THREE.LineSegments && child.geometry.getAttribute('color') !== undefined);
    expect(edges).toHaveLength(1);
    expect(edges[0].layers.isEnabled(BLOOM_LAYER)).toBe(true);
    expect(edges[0].layers.isEnabled(0)).toBe(true);
    const rings = new THREE.Scene();
    createConstellationLines(rings, palette).syncRings([{ ring: 1, label: 'r', radius: 100 }], palette, true);
    for (const loop of rings.children.filter((child) => child instanceof THREE.LineLoop)) {
      expect(loop.layers.isEnabled(BLOOM_LAYER)).toBe(false);
    }
  });
});

interface RenderCall {
  target: THREE.WebGLRenderTarget | null;
  layersMask: number;
  background: THREE.Scene['background'];
  /** What was drawn: a scene, or the full-screen quad whose material is the pass. */
  drawn: unknown;
  /** The gain the orb shader was told to apply at the time of the draw. */
  orbGain: number;
}

function fakeRenderer(initialTarget: THREE.WebGLRenderTarget | null) {
  const calls: RenderCall[] = [];
  let target = initialTarget;
  let currentSceneBackground: () => THREE.Scene['background'] = () => null;
  let currentCameraMask: () => number = () => 0;
  const renderer = {
    autoClear: true,
    getDrawingBufferSize: (out: THREE.Vector2) => out.set(800, 600),
    getRenderTarget: () => target,
    setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { target = next; },
    getClearAlpha: () => 1,
    getClearColor: (out: THREE.Color) => out.set(0x123456),
    setClearColor: () => undefined,
    render: (drawn: unknown) => {
      calls.push({ target, layersMask: currentCameraMask(), background: currentSceneBackground(), drawn, orbGain: orbBloomGain.value });
    },
  };
  return {
    renderer: renderer as unknown as THREE.WebGLRenderer,
    raw: renderer,
    calls,
    watch(scene: THREE.Scene, camera: THREE.Camera) {
      currentSceneBackground = () => scene.background;
      currentCameraMask = () => camera.layers.mask;
    },
  };
}

describe('constellation bloom', () => {
  const blooms: Array<{ dispose: () => void }> = [];
  afterEach(() => {
    for (const bloom of blooms.splice(0)) bloom.dispose();
  });

  it('draws only the bloom layer, on no backdrop, then restores the scene, camera and renderer exactly', () => {
    const bloom = createConstellationBloom();
    blooms.push(bloom);
    const scene = new THREE.Scene();
    const backdrop = new THREE.Color(0x101010);
    scene.background = backdrop;
    const camera = new THREE.PerspectiveCamera();
    const fake = fakeRenderer(null);
    fake.watch(scene, camera);
    const mask = camera.layers.mask;

    bloom.render(fake.renderer, scene, camera);

    // The glowing objects are drawn first, alone and without the backdrop.
    expect(fake.calls[0].layersMask).toBe(1 << BLOOM_LAYER);
    expect(fake.calls[0].background).toBeNull();
    expect(fake.calls[0].target).not.toBeNull();
    // Three half-size copies, a blur along each axis for each of four levels, then the composite onto the screen.
    expect(fake.calls).toHaveLength(1 + 3 + 8 + 1);
    expect(fake.calls[fake.calls.length - 1].target).toBeNull();
    // Nothing is left changed.
    expect(scene.background).toBe(backdrop);
    expect(camera.layers.mask).toBe(mask);
    expect(fake.raw.autoClear).toBe(true);
  });

  it('draws the orbs into the bloom at a reduced gain, on either kind of canvas, and restores full gain for normal frames', () => {
    const bloom = createConstellationBloom();
    blooms.push(bloom);
    for (const onLightCanvas of [false, true]) {
      const fake = fakeRenderer(null);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();
      fake.watch(scene, camera);
      expect(orbBloomGain.value).toBe(1);
      bloom.render(fake.renderer, scene, camera, onLightCanvas);
      expect(fake.calls[0].orbGain).toBeGreaterThan(0);
      expect(fake.calls[0].orbGain).toBeLessThan(1);
      expect(orbBloomGain.value).toBe(1);
    }
  });

  it('restores full orb gain even when drawing the bloom layer throws', () => {
    const bloom = createConstellationBloom();
    blooms.push(bloom);
    const fake = fakeRenderer(null);
    fake.raw.render = () => {
      throw new Error('lost context');
    };
    expect(() => bloom.render(fake.renderer, new THREE.Scene(), new THREE.PerspectiveCamera())).toThrow('lost context');
    expect(orbBloomGain.value).toBe(1);
  });

  it('adds light over a dark canvas and multiplies a tint over a light one', () => {
    const bloom = createConstellationBloom();
    blooms.push(bloom);
    const lastBlending = (onLightCanvas: boolean | undefined) => {
      const fake = fakeRenderer(null);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();
      fake.watch(scene, camera);
      bloom.render(fake.renderer, scene, camera, onLightCanvas);
      const composite = fake.calls[fake.calls.length - 1];
      expect(composite.target).toBeNull();
      return ((composite.drawn as THREE.Mesh).material as THREE.ShaderMaterial).blending;
    };
    expect(lastBlending(undefined)).toBe(THREE.AdditiveBlending);
    expect(lastBlending(false)).toBe(THREE.AdditiveBlending);
    expect(lastBlending(true)).toBe(THREE.MultiplyBlending);
    expect(lastBlending(false)).toBe(THREE.AdditiveBlending);
  });

  it('does nothing for a drawing buffer too small to blur', () => {
    const bloom = createConstellationBloom();
    blooms.push(bloom);
    const fake = fakeRenderer(null);
    fake.raw.getDrawingBufferSize = (out: THREE.Vector2) => out.set(2, 2);
    bloom.render(fake.renderer, new THREE.Scene(), new THREE.PerspectiveCamera());
    expect(fake.calls).toHaveLength(0);
  });

  it('can be disposed before it ever draws', () => {
    expect(() => createConstellationBloom().dispose()).not.toThrow();
  });
});

describe('bloom preference', () => {
  afterEach(() => window.localStorage.clear());

  it('is on by default and remembers turning it off and on again', () => {
    expect(loadBloomEnabled()).toBe(true);
    saveBloomEnabled(false);
    expect(loadBloomEnabled()).toBe(false);
    saveBloomEnabled(true);
    expect(loadBloomEnabled()).toBe(true);
  });
});
