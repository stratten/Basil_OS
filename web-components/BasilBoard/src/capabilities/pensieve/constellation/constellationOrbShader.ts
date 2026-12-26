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
import { orbBloomGain } from './constellation3dBloom';
import { DEPTH_FADE_GLSL_FUNCTION, createDepthFadeUniforms, type DepthFadeUniforms } from './constellation3dDepthFade';

const ORB_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;
  varying vec3 vViewPos;
  varying vec3 vCenterView;
  varying float vRadiusView;

  void main() {
    vLocalPos = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    // The orb's own center and radius in view space, so the fragment shader can place a smaller sphere at the same center. The geometry is a unit sphere scaled uniformly, so the first column's length is the radius.
    vViewPos = mvPos.xyz;
    vCenterView = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vRadiusView = length(modelViewMatrix[0].xyz);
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
  uniform float uBloomGain;
  uniform float uSurfaceTexture;
  uniform float uIsLightTheme;
  uniform float uWarmWeight;
  uniform vec3 uCoreColor;
  uniform vec3 uCoreMarkColor;
  uniform float uCoreStrength;
  uniform vec3 uDepthFadeColor;
${DEPTH_FADE_GLSL_FUNCTION}
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;
  varying vec3 vViewPos;
  varying vec3 vCenterView;
  varying float vRadiusView;

  // The yellow core is a real sphere at the orb's center, this fraction of its radius.
  const float CORE_RADIUS = 0.46;

  // The opacity from which an orb is drawn opaque, with no blending. Kept equal to the 0.99 the material and the per-frame step use to switch an orb between opaque and see-through.
  const float ORB_OPAQUE_FROM = 0.99;

  // How far, as a fraction of the shell's brightness, the surface texture swings the body color at full strength.
  const float SURFACE_TEXTURE_DEPTH = 0.22;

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

  float surfaceHash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  // Smooth value noise on a 3D lattice, 0 to 1.
  float surfaceNoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    float x00 = mix(surfaceHash(i), surfaceHash(i + vec3(1.0, 0.0, 0.0)), f.x);
    float x10 = mix(surfaceHash(i + vec3(0.0, 1.0, 0.0)), surfaceHash(i + vec3(1.0, 1.0, 0.0)), f.x);
    float x01 = mix(surfaceHash(i + vec3(0.0, 0.0, 1.0)), surfaceHash(i + vec3(1.0, 0.0, 1.0)), f.x);
    float x11 = mix(surfaceHash(i + vec3(0.0, 1.0, 1.0)), surfaceHash(i + vec3(1.0, 1.0, 1.0)), f.x);
    return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
  }

  // Frosted-glass variation across the shell, roughly -1 to 1, fixed to the orb so it turns with the camera. Broad cloudy patches are always present; the finer mottling and grain fade in only once a pixel is small enough to resolve them, so a distant orb never shimmers and a close one shows more detail. Each orb has its own pattern, seeded by its phase offset.
  float surfaceVariation(vec3 dir, float seed, float pixelSpan) {
    vec3 p = dir + vec3(seed * 7.31, seed * 3.17, seed * 5.53);
    float clouds = surfaceNoise(p * 2.6) * 2.0 - 1.0;
    float mottle = surfaceNoise(p * 7.0 + 11.3) * 2.0 - 1.0;
    float grain = surfaceNoise(p * 22.0 + 23.7) * 2.0 - 1.0;
    float mottleShown = 1.0 - smoothstep(0.35, 0.9, 7.0 * pixelSpan);
    float grainShown = 1.0 - smoothstep(0.35, 0.9, 22.0 * pixelSpan);
    return clouds * 0.55 + mottle * 0.30 * mottleShown + grain * 0.15 * grainShown;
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

    // While the bloom pass draws the orbs, only a blurred smear of each one's color is ever used, so skip the caustics, rim, sheen, core and compression and write the body tinted toward the accent. This keeps the second drawing of every orb cheap, which matters most while a hover is easing every orb's highlight.
    if (uBloomGain < 1.0) {
      vec3 blurSource = mix(body, uAccentColor, 0.28 + fresnel * 0.3);
      blurSource = mix(blurSource, uDepthFadeColor, depthFadeAmount(-vViewPos.z) * 0.8);
      // An orb below ORB_OPAQUE_FROM is drawn with blending, which already multiplies its color by its alpha; an opaque orb is drawn with none. Scaling the color by the gain only for the opaque one makes the glow the same just either side of that threshold, so an orb fading in or out never jumps in glow when it switches.
      float blended = 1.0 - step(ORB_OPAQUE_FROM, uOpacity);
      gl_FragColor = vec4(clamp(blurSource, 0.0, 1.0) * mix(uBloomGain, 1.0, blended), clamp(uOpacity, 0.0, 1.0) * uBloomGain);
      return;
    }

    // Surface texture: lighter and darker patches in the shell's own color, easing off toward the rim where the glass edge takes over.
    if (uSurfaceTexture > 0.0) {
      vec3 surfaceDir = normalize(vLocalPos);
      float variation = surfaceVariation(surfaceDir, uPhaseOffset, length(fwidth(surfaceDir)));
      body = clamp(body * (1.0 + variation * SURFACE_TEXTURE_DEPTH * uSurfaceTexture * (1.0 - fresnel * 0.7)), 0.0, 1.0);
    }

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

    // A yellow core with an exclamation mark marks an agent task paused on the user. The core is a smaller sphere sharing this orb's center, found by casting the camera ray through this fragment into it, so it is centered on the orb from every angle and has its own shading. The orb's shell is then drawn over it, which is what makes it read as glass.
    if (uCoreStrength > 0.001) {
      vec3 ray = normalize(vViewPos);
      float coreR = vRadiusView * CORE_RADIUS;
      float rayToCenter = dot(ray, vCenterView);
      float clearance = rayToCenter * rayToCenter - (dot(vCenterView, vCenterView) - coreR * coreR);
      if (clearance > 0.0) {
        vec3 hit = ray * (rayToCenter - sqrt(clearance));
        vec3 Nc = normalize(hit - vCenterView);

        // The mark's frame faces the camera with screen-up as its up, so the "!" stays upright however the view is orbited.
        vec3 axis = normalize(-vCenterView);
        vec3 frameRight = normalize(cross(vec3(0.0, 1.0, 0.0), axis));
        vec3 frameUp = cross(axis, frameRight);
        vec2 c = vec2(dot(Nc, frameRight), dot(Nc, frameUp));
        float markBar = (1.0 - smoothstep(0.15, 0.20, abs(c.x))) * smoothstep(-0.14, -0.10, c.y) * (1.0 - smoothstep(0.58, 0.64, c.y));
        float markPoint = 1.0 - smoothstep(0.17, 0.21, length(c - vec2(0.0, -0.46)));
        float mark = clamp(markBar + markPoint, 0.0, 1.0);

        // The core's own satin shading: darker toward its edge, a luminous rim, and a soft sheen from the same upper-left light as the shell.
        float coreNdv = clamp(dot(Nc, -ray), 0.0, 1.0);
        float coreTop = clamp(Nc.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 coreBody = mix(uCoreColor * 0.52, uCoreColor * 1.04, pow(coreNdv, 0.8) * 0.7 + coreTop * 0.3);
        float coreRim = pow(1.0 - coreNdv, 2.2);
        coreBody = mix(coreBody, 1.0 - (1.0 - coreBody) * (1.0 - uCoreColor), coreRim * 0.55);
        float coreSheen = smoothstep(0.55, 0.95, dot(Nc, normalize(vec3(-0.35, 0.62, 0.70)))) * 0.30 * (1.0 - mark);
        vec3 coreLit = mix(coreBody, vec3(1.0), coreSheen);
        coreLit = mix(coreLit, uCoreMarkColor, mark * 0.96);

        // Seen through the shell: a little of the shell's own color, then the shell's rim and sheen over the top.
        vec3 seen = mix(coreLit, result, 0.14);
        float shellSheen = smoothstep(0.66, 0.98, dot(N, normalize(vec3(-0.35, 0.62, 0.70)))) * 0.24;
        seen = 1.0 - (1.0 - seen) * (1.0 - rimTarget * fresnel * 0.40);
        seen = 1.0 - (1.0 - seen) * (1.0 - vec3(0.92, 0.95, 1.0) * shellSheen);

        // The core's edge is anti-aliased by how far inside the sphere's silhouette the ray passed.
        float coreCover = smoothstep(0.0, 0.08, clearance / (coreR * coreR));
        result = mix(result, seen, coreCover * clamp(uCoreStrength, 0.0, 1.0));
      }
    }

    // Atmospheric depth: an orb behind the point the camera orbits gives up some of its color to the background, so the back of the map recedes. The same fade dims edges and glows.
    result = mix(result, uDepthFadeColor, depthFadeAmount(-vViewPos.z) * 0.8);

    // uBloomGain is 1 except while the bloom pass draws the orbs, when it scales the orb down to a gentle source of glow.
    gl_FragColor = vec4(clamp(result, 0.0, 1.0) * uBloomGain, clamp(uOpacity, 0.0, 1.0) * uBloomGain);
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

/** How strongly the shell's surface texture shows: 0 turns it off and 1 is the full designed amount. */
export const ORB_SURFACE_TEXTURE_STRENGTH = 1;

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
  /** The yellow core of a task that waits on the user: its color, the color of the "!" inside it, and how visible it is (0 hides it). */
  coreColor: THREE.Color;
  coreMarkColor: THREE.Color;
  coreStrength: number;
  /** The fade-by-distance values shared by every orb. Omitted, the orb does not fade. */
  depthFade?: DepthFadeUniforms;
  /** How strongly the shell's surface texture shows (0 hides it). Defaults to ORB_SURFACE_TEXTURE_STRENGTH. */
  surfaceTexture?: number;
}

export function createConstellationOrbMaterial(options: ConstellationOrbMaterialOptions): THREE.ShaderMaterial {
  const isOpaque = options.opacity >= 0.99;
  const initialTime = options.initialTime ?? (3.2 + options.phaseOffset);
  const depthFade = options.depthFade ?? createDepthFadeUniforms();
  if (!options.depthFade) depthFade.uDepthFadeStrength.value = 0;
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
      uBloomGain: orbBloomGain,
      uSurfaceTexture: { value: options.surfaceTexture ?? ORB_SURFACE_TEXTURE_STRENGTH },
      uIsLightTheme: { value: options.isLightTheme ? 1.0 : 0.0 },
      uWarmWeight: { value: computeWarmBaseWeight(options.baseColor) },
      uCoreColor: { value: options.coreColor.clone() },
      uCoreMarkColor: { value: options.coreMarkColor.clone() },
      uCoreStrength: { value: options.coreStrength },
      // The same objects for every orb, so one per-frame update reaches them all.
      uDepthFocus: depthFade.uDepthFocus,
      uDepthFadeRange: depthFade.uDepthFadeRange,
      uDepthFadeStrength: depthFade.uDepthFadeStrength,
      uDepthFadeColor: depthFade.uDepthFadeColor,
    },
  });
}

export function colorRelativeLuminance(color: THREE.Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}
