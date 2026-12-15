/**
 * Basil-grade 3D Constellation orb ShaderMaterial.
 *
 * Ports the core optical principles of Basil's processing bubble (`web-components/shared/bubble/bubbleShaders.ts`)
 * into a 3D sphere shader:
 *  - Soft-knee highlight compression (`softKnee`) + `warmBaseWeight` so light/pastel spheres stay crisp and
 *    saturated red/amber glows stay rich without flat white clipping.
 *  - Sine-driven internal luminous caustic ribbons (GPU-only via `uTime`) for focal hubs and glowing rule nodes.
 *  - Satin-glass Fresnel rim and translucent inner depth replacing external plastic directional specular spots.
 */

import * as THREE from 'three';

const ORB_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  void main() {
    vLocalPos = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const ORB_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform vec3 uBaseColor;
  uniform vec3 uAccentColor;
  uniform vec3 uGlowColor;
  uniform float uGlowIntensity;
  uniform float uCausticStrength;
  uniform float uTime;
  uniform float uPhaseOffset;
  uniform float uPulseSpeed;
  uniform float uHighlightBoost;
  uniform float uOpacity;
  uniform float uIsLightTheme;
  uniform float uWarmWeight;

  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  vec3 softKnee(vec3 value, float knee, float ceiling) {
    vec3 compressed = knee + (ceiling - knee) * (1.0 - exp(-(value - knee) / (ceiling - knee)));
    return mix(value, compressed, step(knee, value));
  }

  // Lightweight two-wave internal luminous caustics preserving Basil's organic satin-glass feel at <50% ALU cost.
  float internalCaustics(vec3 p, float t) {
    float w1 = sin(p.x * 2.8 + p.z * 1.35 + t * 0.9);
    float w2 = cos(p.y * 3.0 - p.x * 1.15 - t * 0.72);
    float ribbon = smoothstep(0.14, 0.96, 0.5 + 0.5 * (w1 * 0.58 + w2 * 0.42));
    return clamp(ribbon, 0.0, 1.0);
  }

  void main() {
    vec3 N = normalize(vNormalView);
    vec3 V = normalize(vViewDir);
    float ndv = clamp(dot(N, V), 0.0, 1.0);

    // Subtle view-space studio gradient (soft satin depth, never a harsh plastic spotlight dot).
    float topGrad = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    float coreDepth = pow(ndv, 0.85);
    float fresnel = pow(1.0 - ndv, 2.35);

    // Calibrate base body richness so light themes retain crisp depth without washing out.
    vec3 deepTone = mix(uBaseColor * 0.46, uBaseColor * 0.74, uIsLightTheme);
    vec3 midTone = mix(uBaseColor * 0.92, uBaseColor * 1.02, uIsLightTheme);
    vec3 body = mix(deepTone, midTone, coreDepth * 0.72 + topGrad * 0.28);

    // Screen-blend internal luminous caustics in sRGB-like space for organic Basil feel.
    float pulseWave = uPulseSpeed > 0.0
      ? (0.82 + 0.18 * sin(uTime * uPulseSpeed + uPhaseOffset))
      : 1.0;
    float caustic = internalCaustics(normalize(vLocalPos), uTime * 0.85 + uPhaseOffset);
    float causticAlpha = caustic * (uCausticStrength + uHighlightBoost * 0.28) * pulseWave;
    vec3 screenAccent = 1.0 - (1.0 - body) * (1.0 - uAccentColor);
    vec3 result = mix(body, screenAccent, clamp(causticAlpha, 0.0, 0.88));

    // Soft glass Fresnel rim + rule glow infusion.
    vec3 rimTarget = mix(uAccentColor, uGlowColor, clamp(uGlowIntensity, 0.0, 1.0));
    float rimStrength = fresnel * (0.48 + uGlowIntensity * 0.55 + uHighlightBoost * 0.35) * pulseWave;
    vec3 screenRim = 1.0 - (1.0 - result) * (1.0 - rimTarget);
    result = mix(result, screenRim, clamp(rimStrength, 0.0, 0.9));

    // Subtle upper-left satin sheen band (wide and diffuse, never a sharp dot).
    float sheen = smoothstep(0.68, 0.98, dot(N, normalize(vec3(-0.35, 0.62, 0.70)))) * 0.16;
    result = mix(result, 1.0 - (1.0 - result) * (1.0 - vec3(0.92, 0.95, 1.0)), sheen);

    // Directional chroma-preserving soft-knee compression (ported directly from bubbleShaders.ts).
    vec3 uncompressed = result;
    vec3 singleScreen = 1.0 - (1.0 - uBaseColor) * (1.0 - uAccentColor);
    vec3 highlightRange = max(singleScreen - uBaseColor, vec3(0.0001));
    vec3 normalizedHighlight = max(result - uBaseColor, vec3(0.0)) / highlightRange;
    float highlightLevel = max(normalizedHighlight.r, max(normalizedHighlight.g, normalizedHighlight.b));
    if (highlightLevel > 0.60) {
      float compressedLevel = 0.60 + 0.20 * (1.0 - exp(-(highlightLevel - 0.60) / 0.20));
      result = uBaseColor + (result - uBaseColor) * (compressedLevel / highlightLevel);
    }

    if (uWarmWeight > 0.0) {
      vec3 whiteHeadroom = max(1.0 - uBaseColor, vec3(0.0001));
      vec3 whiteHighlight = softKnee(max(uncompressed - uBaseColor, vec3(0.0)) / whiteHeadroom, 0.68, 0.94);
      result = mix(result, uBaseColor + whiteHeadroom * whiteHighlight, uWarmWeight * 0.72);
    }

    // Extra crisp dark-glass edge grounding in light mode so orbs pop cleanly against bright canvases.
    if (uIsLightTheme > 0.5) {
      float edgeOutline = smoothstep(0.62, 0.96, 1.0 - ndv) * 0.22;
      result = mix(result, uBaseColor * 0.55, edgeOutline);
    }

    gl_FragColor = vec4(clamp(result, 0.0, 1.0), clamp(uOpacity, 0.0, 1.0));
  }
`;

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Precompute warm-hue weight on CPU once per orb/theme change instead of running HSV branches on every fragment. */
export function computeWarmBaseWeight(color: THREE.Color): number {
  const maxChannel = Math.max(color.r, color.g, color.b);
  const minChannel = Math.min(color.r, color.g, color.b);
  const chroma = maxChannel - minChannel;
  if (chroma < 0.0001) return 0;
  let hue = 0;
  if (maxChannel === color.r) {
    hue = (((color.g - color.b) / chroma) % 6 + 6) % 6;
  } else if (maxChannel === color.g) {
    hue = (color.b - color.r) / chroma + 2;
  } else {
    hue = (color.r - color.g) / chroma + 4;
  }
  hue *= 60;
  const hueWeight = hue < 180 ? 1 - smoothstepCpu(60, 80, hue) : smoothstepCpu(320, 340, hue);
  const saturationWeight = smoothstepCpu(0.35, 0.55, chroma / maxChannel);
  return hueWeight * saturationWeight;
}

export interface ConstellationOrbMaterialOptions {
  baseColor: THREE.Color;
  accentColor: THREE.Color;
  glowColor: THREE.Color;
  glowIntensity: number;
  causticStrength: number;
  phaseOffset: number;
  pulseSpeed: number;
  opacity: number;
  isLightTheme: boolean;
  initialTime?: number;
}

export function createConstellationOrbMaterial(options: ConstellationOrbMaterialOptions): THREE.ShaderMaterial {
  const isOpaque = options.opacity >= 0.99;
  const initialTime = options.initialTime ?? (3.2 + options.phaseOffset);
  return new THREE.ShaderMaterial({
    vertexShader: ORB_VERTEX_SHADER,
    fragmentShader: ORB_FRAGMENT_SHADER,
    transparent: !isOpaque,
    depthWrite: true,
    uniforms: {
      uBaseColor: { value: options.baseColor.clone() },
      uAccentColor: { value: options.accentColor.clone() },
      uGlowColor: { value: options.glowColor.clone() },
      uGlowIntensity: { value: options.glowIntensity },
      uCausticStrength: { value: options.causticStrength },
      uTime: { value: initialTime },
      uPhaseOffset: { value: options.phaseOffset },
      uPulseSpeed: { value: options.pulseSpeed },
      uHighlightBoost: { value: 0 },
      uOpacity: { value: options.opacity },
      uIsLightTheme: { value: options.isLightTheme ? 1.0 : 0.0 },
      uWarmWeight: { value: computeWarmBaseWeight(options.baseColor) },
    },
  });
}

export function colorRelativeLuminance(color: THREE.Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}
