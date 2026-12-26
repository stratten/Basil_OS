import * as THREE from 'three';

/** How far behind the focus plane (the point the camera orbits, in scene units) the fade takes to reach its full strength. The whole map is about 33 units across, so the farthest orbs reach most of the way. */
const DEPTH_FADE_RANGE = 30;
/** How much the farthest things lose: orbs give up this share of their color to the background, edges and glows this share of their opacity. */
const DEPTH_FADE_STRENGTH = 0.62;

/** The values every depth-faded material shares, so one update per frame reaches every orb, edge, glow and halo. */
export interface DepthFadeUniforms {
  /** Distance from the camera to the point it orbits; things nearer than this are not faded at all. */
  uDepthFocus: { value: number };
  uDepthFadeRange: { value: number };
  uDepthFadeStrength: { value: number };
  /** What distant orbs fade toward, in the same unconverted space the orb shader writes its colors in. */
  uDepthFadeColor: { value: THREE.Color };
}

export function createDepthFadeUniforms(): DepthFadeUniforms {
  return {
    uDepthFocus: { value: 30 },
    uDepthFadeRange: { value: DEPTH_FADE_RANGE },
    uDepthFadeStrength: { value: DEPTH_FADE_STRENGTH },
    uDepthFadeColor: { value: new THREE.Color(0x000000) },
  };
}

/** Points the fade at the camera's current distance from its orbit point. */
export function updateDepthFadeFocus(uniforms: DepthFadeUniforms, camera: THREE.Camera, target: THREE.Vector3): void {
  uniforms.uDepthFocus.value = camera.position.distanceTo(target);
}

/** The same curve the shaders use, for what is drawn outside WebGL (the labels): how much of the fade applies at a view depth, from 0 (none) to the full strength. */
export function depthFadeAmountAt(uniforms: DepthFadeUniforms, viewDepth: number): number {
  const t = Math.min(1, Math.max(0, (viewDepth - uniforms.uDepthFocus.value) / uniforms.uDepthFadeRange.value));
  return uniforms.uDepthFadeStrength.value * t * t * (3 - 2 * t);
}

/** The orb shader writes its colors straight to the screen, unconverted, so the color distant orbs fade toward is the background as displayed (its sRGB value), not its linear working value. */
export function setDepthFadeBackground(uniforms: DepthFadeUniforms, background: THREE.Color): void {
  const displayed = { r: 0, g: 0, b: 0 };
  background.getRGB(displayed, THREE.SRGBColorSpace);
  uniforms.uDepthFadeColor.value.setRGB(displayed.r, displayed.g, displayed.b, THREE.LinearSRGBColorSpace);
}

/** GLSL for the orb shader and the patched materials: how much of the fade applies at a view depth, from 0 (none) to the full strength. */
export const DEPTH_FADE_GLSL_FUNCTION = /* glsl */ `
  uniform float uDepthFocus;
  uniform float uDepthFadeRange;
  uniform float uDepthFadeStrength;

  float depthFadeAmount(float viewDepth) {
    return uDepthFadeStrength * smoothstep(0.0, 1.0, (viewDepth - uDepthFocus) / uDepthFadeRange);
  }
`;

/** Fades a line, sprite or basic mesh material by distance, by scaling its opacity. It works through opacity instead of scene fog because additive materials would add fog's color instead of fading away. */
export function applyDepthFade(material: THREE.Material, uniforms: DepthFadeUniforms): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uDepthFocus = uniforms.uDepthFocus;
    shader.uniforms.uDepthFadeRange = uniforms.uDepthFadeRange;
    shader.uniforms.uDepthFadeStrength = uniforms.uDepthFadeStrength;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${DEPTH_FADE_GLSL_FUNCTION}\nvarying float vDepthFade;`)
      .replace('#include <fog_vertex>', '#include <fog_vertex>\n  vDepthFade = 1.0 - depthFadeAmount(-mvPosition.z);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vDepthFade;')
      .replace('#include <opaque_fragment>', 'diffuseColor.a *= vDepthFade;\n  #include <opaque_fragment>');
  };
  material.customProgramCacheKey = () => 'constellation-depth-fade';
  material.needsUpdate = true;
}
