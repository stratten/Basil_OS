import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { ConstellationNode } from './constellationScene';

// A circle of on-screen radius r drawn with n segments deviates from the true curve by about r * pi^2 / (2 * n^2) px, so each tier keeps silhouette error under half a device pixel up to its radius.
const ROUND_DETAIL_TIERS: ReadonlyArray<{ maxRadiusPx: number; segments: number }> = [
  { maxRadiusPx: 100, segments: 32 },
  { maxRadiusPx: 400, segments: 64 },
  { maxRadiusPx: 1600, segments: 128 },
  { maxRadiusPx: Infinity, segments: 256 },
];

// Orbit paths pass right by the camera at close zoom; line vertices are cheap enough to stay dense instead of tiering.
const ORBIT_PATH_POINTS = 512;

const TODO_CORNER_RADIUS = 0.36;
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
    (segments) => new RoundedBoxGeometry(1.62, 1.62, 1.62, Math.max(2, segments / 4), TODO_CORNER_RADIUS),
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

export function createSoftGlowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
  grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.32)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}
