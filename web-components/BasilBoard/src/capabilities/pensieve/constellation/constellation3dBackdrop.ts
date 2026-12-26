import * as THREE from 'three';
import type { ResolvedConstellationPalette } from './constellation3dVisuals';

const BACKDROP_TEXTURE_SIZE = 512;
/** How far the pane's edges darken toward the corners, as a share of the theme background. */
const DARK_VIGNETTE_EDGE_SCALE = 0.58;
const LIGHT_VIGNETTE_EDGE_SCALE = 0.78;
/** How far the edges and the middle ring of a light pane take on the theme's primary color, so a light map sits in a faint cool wash instead of a flat white page. */
const LIGHT_EDGE_TINT = 0.12;
const LIGHT_MID_TINT = 0.05;
/** How far the middle of a dark pane lifts toward the theme's primary color, so the map sits in a faint pool of light instead of a flat fill. */
const DARK_CENTER_LIFT = 0.07;
/** Noise added to each 8-bit channel of the backdrop, in channel steps, to keep the wide dark gradient from banding. */
const BACKDROP_DITHER_STEPS = 1.5;

/** How strong the strongest dust speck is on a light pane, where it is a dark mark on a pale ground. */
const LIGHT_DUST_ALPHA = 0.85;
const DUST_COUNT = 1400;
const DUST_MIN_RADIUS = 18;
const DUST_MAX_RADIUS = 260;
const DUST_POINT_SIZE_PX = 3.2;
const DUST_SEED = 0x51ab1e;
const DUST_SPRITE_SIZE = 32;

export interface ConstellationBackdrop {
  /** Repaints the vignette and recolors the dust for the current theme; on a light theme the vignette gains a faint tint of the primary color and the dust is drawn as ink-colored specks, since added light would not show. */
  applyTheme: (palette: ResolvedConstellationPalette) => void;
  dispose: () => void;
}

/** A small deterministic generator, so the dust sits in the same places on every mount. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cssRgb(color: THREE.Color): string {
  return `#${color.getHexString(THREE.SRGBColorSpace)}`;
}

/** The screen-space backdrop: a radial vignette in the theme's own background color, with noise added to hide banding. It is stretched over the pane, so it stays put while the camera moves. Returns null where there is no 2D canvas. */
export function createBackdropTexture(palette: ResolvedConstellationPalette): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = BACKDROP_TEXTURE_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const edge = palette.bgColor.clone().multiplyScalar(palette.isLightTheme ? LIGHT_VIGNETTE_EDGE_SCALE : DARK_VIGNETTE_EDGE_SCALE);
  if (palette.isLightTheme) edge.lerp(palette.primaryColor, LIGHT_EDGE_TINT);
  const center = palette.isLightTheme
    ? palette.bgColor.clone()
    : palette.bgColor.clone().lerp(palette.primaryColor, DARK_CENTER_LIFT);
  const middle = palette.bgColor.clone().lerp(center, 0.35);
  if (palette.isLightTheme) middle.lerp(palette.primaryColor, LIGHT_MID_TINT);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * Math.SQRT1_2);
  grad.addColorStop(0, cssRgb(center));
  grad.addColorStop(0.45, cssRgb(middle));
  grad.addColorStop(1, cssRgb(edge));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const image = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const noise = (Math.random() - 0.5) * 2 * BACKDROP_DITHER_STEPS;
    image.data[i] = Math.max(0, Math.min(255, Math.round(image.data[i] + noise)));
    image.data[i + 1] = Math.max(0, Math.min(255, Math.round(image.data[i + 1] + noise)));
    image.data[i + 2] = Math.max(0, Math.min(255, Math.round(image.data[i + 2] + noise)));
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createDustSpriteTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = DUST_SPRITE_SIZE;
  canvas.height = DUST_SPRITE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(DUST_SPRITE_SIZE / 2, DUST_SPRITE_SIZE / 2, 0, DUST_SPRITE_SIZE / 2, DUST_SPRITE_SIZE / 2, DUST_SPRITE_SIZE / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.35, 'rgba(255, 255, 255, 0.45)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, DUST_SPRITE_SIZE, DUST_SPRITE_SIZE);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/** Positions on a shell between the two radii, spread evenly through its volume, each with a dimness that makes some specks read as farther away. */
export function createDustLayout(count: number, minRadius: number, maxRadius: number, seed: number): { positions: Float32Array; dimness: Float32Array } {
  const random = seededRandom(seed);
  const positions = new Float32Array(count * 3);
  const dimness = new Float32Array(count);
  const minCubed = minRadius ** 3;
  const maxCubed = maxRadius ** 3;
  for (let i = 0; i < count; i += 1) {
    const radius = Math.cbrt(minCubed + random() * (maxCubed - minCubed));
    const cosPolar = random() * 2 - 1;
    const sinPolar = Math.sqrt(1 - cosPolar * cosPolar);
    const azimuth = random() * Math.PI * 2;
    positions[i * 3] = radius * sinPolar * Math.cos(azimuth);
    positions[i * 3 + 1] = radius * cosPolar;
    positions[i * 3 + 2] = radius * sinPolar * Math.sin(azimuth);
    dimness[i] = 0.25 + 0.75 * random() ** 2;
  }
  return { positions, dimness };
}

/** Owns what sits behind the map: the vignette background and a sparse field of dust that gives the camera parallax to read depth against. Neither takes part in picking or in fitting the camera. */
export function createConstellationBackdrop(threeScene: THREE.Scene, palette: ResolvedConstellationPalette): ConstellationBackdrop {
  let backdropTexture: THREE.CanvasTexture | null = null;

  const layout = createDustLayout(DUST_COUNT, DUST_MIN_RADIUS, DUST_MAX_RADIUS, DUST_SEED);
  const dustColors = new Float32Array(DUST_COUNT * 4);
  const dustGeometry = new THREE.BufferGeometry();
  dustGeometry.setAttribute('position', new THREE.BufferAttribute(layout.positions, 3));
  dustGeometry.setAttribute('color', new THREE.BufferAttribute(dustColors, 4));
  const dustSprite = createDustSpriteTexture();
  const dustMaterial = new THREE.PointsMaterial({
    size: DUST_POINT_SIZE_PX,
    sizeAttenuation: false,
    map: dustSprite,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const dust = new THREE.Points(dustGeometry, dustMaterial);
  // The dust is spread over a huge shell, so its bounds say nothing useful about whether it is in view; skip culling it.
  dust.frustumCulled = false;
  threeScene.add(dust);

  const dustTint = new THREE.Color();
  const applyTheme = (nextPalette: ResolvedConstellationPalette) => {
    backdropTexture?.dispose();
    backdropTexture = createBackdropTexture(nextPalette);
    threeScene.background = backdropTexture;

    // On a dark pane the dust adds light; on a light one it is drawn as faint ink-colored specks, since added light would not show.
    const blending = nextPalette.isLightTheme ? THREE.NormalBlending : THREE.AdditiveBlending;
    if (dustMaterial.blending !== blending) {
      dustMaterial.blending = blending;
      dustMaterial.needsUpdate = true;
    }
    if (nextPalette.isLightTheme) dustTint.copy(nextPalette.secondaryColor).lerp(nextPalette.primaryColor, 0.5).multiplyScalar(0.75);
    else dustTint.copy(nextPalette.primaryColor).lerp(new THREE.Color(0xffffff), 0.55);
    for (let i = 0; i < DUST_COUNT; i += 1) {
      dustColors[i * 4] = dustTint.r;
      dustColors[i * 4 + 1] = dustTint.g;
      dustColors[i * 4 + 2] = dustTint.b;
      dustColors[i * 4 + 3] = layout.dimness[i] * (nextPalette.isLightTheme ? LIGHT_DUST_ALPHA : 0.55);
    }
    (dustGeometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  };
  applyTheme(palette);

  return {
    applyTheme,
    dispose() {
      threeScene.background = null;
      backdropTexture?.dispose();
      backdropTexture = null;
      threeScene.remove(dust);
      dustGeometry.dispose();
      dustMaterial.dispose();
      dustSprite?.dispose();
    },
  };
}
