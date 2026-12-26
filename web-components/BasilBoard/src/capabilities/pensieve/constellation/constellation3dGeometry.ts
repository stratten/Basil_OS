import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { ConstellationNode } from './constellationScene';
import { TODO_BOX_HALF_EXTENT, TODO_CORNER_RADIUS } from './constellation3dSurface';

// A circle of on-screen radius r drawn with n segments deviates from the true curve by about r * pi^2 / (2 * n^2) px, so each tier keeps silhouette error under half a device pixel up to its radius.
const ROUND_DETAIL_TIERS: ReadonlyArray<{ maxRadiusPx: number; segments: number }> = [
  { maxRadiusPx: 100, segments: 32 },
  { maxRadiusPx: 400, segments: 64 },
  { maxRadiusPx: 1600, segments: 128 },
  { maxRadiusPx: Infinity, segments: 256 },
];

// Orbit paths pass right by the camera at close zoom; line vertices are cheap enough to stay dense instead of tiering.
const ORBIT_PATH_POINTS = 512;

const HALO_RING_OUTER = 1.44;

function roundDetailTierIndex(radiusPx: number): number {
  const idx = ROUND_DETAIL_TIERS.findIndex((tier) => radiusPx <= tier.maxRadiusPx);
  return idx < 0 ? ROUND_DETAIL_TIERS.length - 1 : idx;
}

function createTieredGeometryCache<G extends THREE.BufferGeometry>(build: (segments: number) => G) {
  const tiers: Array<G | null> = ROUND_DETAIL_TIERS.map(() => null);
  return {
    forRadiusPx(radiusPx: number): G {
      const idx = roundDetailTierIndex(radiusPx);
      const cached = tiers[idx];
      if (cached) return cached;
      const built = build(ROUND_DETAIL_TIERS[idx].segments);
      tiers[idx] = built;
      return built;
    },
    dispose() {
      for (const geo of tiers) geo?.dispose();
      tiers.fill(null);
    },
  };
}

function swapGeometry(mesh: THREE.Mesh, geometry: THREE.BufferGeometry): void {
  if (mesh.geometry !== geometry) mesh.geometry = geometry;
}

export interface RoundDetailTarget {
  mesh: THREE.Mesh;
  node: Pick<ConstellationNode, 'form'>;
  warningHalo: THREE.Mesh | null;
}

export interface ConstellationGeometrySet {
  initialNodeGeometry: (form: ConstellationNode['form']) => THREE.BufferGeometry;
  initialHaloGeometry: THREE.BufferGeometry;
  /** Swaps each mesh to the detail tier that matches its current on-screen radius. */
  syncRoundDetail: (targets: Iterable<RoundDetailTarget>, renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) => void;
  dispose: () => void;
}

/** Shared, tiered node geometry. Meshes start at the coarsest tier; syncRoundDetail promotes them before their first draw. */
export function createConstellationGeometrySet(): ConstellationGeometrySet {
  const sphereGeos = createTieredGeometryCache((segments) => new THREE.SphereGeometry(1, segments, Math.round(segments * 0.75)));
  // Each rounded corner is a quarter circle, so it takes a quarter of the full-circle segment budget for its own on-screen radius.
  const todoGeos = createTieredGeometryCache(
    (segments) => new RoundedBoxGeometry(TODO_BOX_HALF_EXTENT * 2, TODO_BOX_HALF_EXTENT * 2, TODO_BOX_HALF_EXTENT * 2, Math.max(2, segments / 4), TODO_CORNER_RADIUS),
  );
  const haloRingGeos = createTieredGeometryCache((segments) => new THREE.RingGeometry(1.28, HALO_RING_OUTER, segments));
  const initialTodoGeo = todoGeos.forRadiusPx(0);
  const initialSphereGeo = sphereGeos.forRadiusPx(0);
  const initialHaloGeometry = haloRingGeos.forRadiusPx(0);

  return {
    initialNodeGeometry: (form) => (form === 'todo' ? initialTodoGeo : initialSphereGeo),
    initialHaloGeometry,
    syncRoundDetail(targets, renderer, camera) {
      const devicePxPerWorldAtUnitDistance =
        renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5));
      for (const target of targets) {
        const distance = Math.max(camera.position.distanceTo(target.mesh.position), camera.near);
        const pxPerWorld = devicePxPerWorldAtUnitDistance / distance;
        const radiusPx = target.mesh.scale.x * pxPerWorld;
        swapGeometry(
          target.mesh,
          target.node.form === 'todo'
            ? todoGeos.forRadiusPx(radiusPx * TODO_CORNER_RADIUS)
            : sphereGeos.forRadiusPx(radiusPx),
        );
        if (target.warningHalo) {
          swapGeometry(target.warningHalo, haloRingGeos.forRadiusPx(target.warningHalo.scale.x * HALO_RING_OUTER * pxPerWorld));
        }
      }
    },
    dispose() {
      sphereGeos.dispose();
      todoGeos.dispose();
      haloRingGeos.dispose();
    },
  };
}

export function createOrbitPathPoints(radius: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < ORBIT_PATH_POINTS; i += 1) {
    const theta = (i / ORBIT_PATH_POINTS) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(theta) * radius, 0, Math.sin(theta) * radius));
  }
  return pts;
}

const GLOW_TEXTURE_SIZE = 256;
const GLOW_PEAK_ALPHA = 0.8;
/** Share of the glow carried by the tight Gaussian core; the rest is the long exponential tail that makes the light feel like it scatters instead of ending at an edge. */
const GLOW_CORE_SHARE = 0.5;
const GLOW_CORE_SHARPNESS = 7;
const GLOW_TAIL_DECAY = 2.2;
/** Radius (0 at the center, 1 at the texture edge) where the glow starts easing to exactly nothing, so no square edge can show. */
const GLOW_FADE_START = 0.68;

/** Alpha of the glow at a radius from 0 (center) to 1 (texture edge): a bright core over a long soft tail, easing to zero at the edge. */
export function glowFalloffAlpha(radius: number): number {
  if (radius >= 1) return 0;
  const core = Math.exp(-GLOW_CORE_SHARPNESS * radius * radius);
  const tail = Math.exp(-GLOW_TAIL_DECAY * radius);
  const fadeT = Math.min(1, Math.max(0, (radius - GLOW_FADE_START) / (1 - GLOW_FADE_START)));
  const edgeFade = 1 - fadeT * fadeT * (3 - 2 * fadeT);
  return GLOW_PEAK_ALPHA * (GLOW_CORE_SHARE * core + (1 - GLOW_CORE_SHARE) * tail) * edgeFade;
}

/** The shared white glow sprite. It is drawn per pixel with a little noise on the 8-bit alpha, because a smooth falloff in only 256 alpha levels would otherwise show faint rings, most visibly where several halos add together. */
export function createSoftGlowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = GLOW_TEXTURE_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const image = ctx.createImageData(size, size);
  const half = size / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const radius = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
      const index = (y * size + x) * 4;
      image.data[index] = 255;
      image.data[index + 1] = 255;
      image.data[index + 2] = 255;
      image.data[index + 3] = Math.max(0, Math.min(255, Math.floor(glowFalloffAlpha(radius) * 255 + Math.random())));
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}
