import type * as THREE from 'three';

/** How far from an orb's center its surface is along the unit direction (dirX, dirY, dirZ) pointing toward the item an edge joins it to, in scene units. Zero for a node that is not drawn. */
export type NodeRadiusSource = (nodeId: string, dirX: number, dirY: number, dirZ: number) => number;

type Out = { [index: number]: number };

/** Where an edge meets an orb it starts with a small smooth cone, like something sticky drawn out of the surface. The cone is the end of the edge: the filament begins where the cone narrows to nothing, so nothing of the filament is drawn inside it. The cone's base radius is this share of the orb's size, but never more than `CONE_MAX_BASE_RADIUS`, in scene units, so a large hub does not grow a wide skirt. */
const CONE_BASE_RADIUS_PER_ORB = 0.107;
export const CONE_MAX_BASE_RADIUS = 0.233;
/** The cone's length is this plus this share of the orb's size, capped at 45% of a short edge's length so the two cones never cross. */
export const CONE_LENGTH = 0.17;
const CONE_LENGTH_ORB_SHARE = 0.04;

/** Each cone is described by eight numbers: where it meets the surface (3), the unit direction it points away from the orb (3), its base radius, and its length. */
export const FLARE_FLOATS_PER_END = 8;
export const FLARE_FLOATS_PER_EDGE = FLARE_FLOATS_PER_END * 2;

function put(out: Out, offset: number, x: number, y: number, z: number): number {
  out[offset] = x;
  out[offset + 1] = y;
  out[offset + 2] = z;
  return offset + 3;
}

function putCone(out: Out, offset: number, cx: number, cy: number, cz: number, dx: number, dy: number, dz: number, radius: number, length: number): void {
  out[offset] = cx;
  out[offset + 1] = cy;
  out[offset + 2] = cz;
  out[offset + 3] = dx;
  out[offset + 4] = dy;
  out[offset + 5] = dz;
  out[offset + 6] = radius;
  out[offset + 7] = length;
}

/** Writes one edge's filament between two orbs as two vertices, along the line between their centers, as the orbs are drawn right now. Each end is where the cone at that orb's surface ends, so the filament starts there and not at the surface. Orbs that touch or overlap leave no visible edge, so both ends are the midpoint. When `coneOut` is given, the two cones are described there from `coneOffset`, `FLARE_FLOATS_PER_EDGE` numbers in all; a cone of zero size draws nothing. Returns the offset after the filament. */
export function writeEdge(
  out: Out,
  offset: number,
  src: THREE.Vector3,
  dst: THREE.Vector3,
  srcId: string,
  dstId: string,
  surfaceOf: NodeRadiusSource,
  coneOut?: Out,
  coneOffset = 0,
): number {
  let next = offset;
  const dx = dst.x - src.x;
  const dy = dst.y - src.y;
  const dz = dst.z - src.z;
  const length = Math.hypot(dx, dy, dz);
  const collapse = (x: number, y: number, z: number) => {
    next = put(out, next, x, y, z);
    next = put(out, next, x, y, z);
    if (coneOut) {
      putCone(coneOut, coneOffset, x, y, z, 0, 0, 0, 0, 0);
      putCone(coneOut, coneOffset + FLARE_FLOATS_PER_END, x, y, z, 0, 0, 0, 0, 0);
    }
    return next;
  };
  if (length === 0) return collapse(src.x, src.y, src.z);
  const ux = dx / length;
  const uy = dy / length;
  const uz = dz / length;
  const srcSurface = surfaceOf(srcId, ux, uy, uz);
  const dstSurface = surfaceOf(dstId, -ux, -uy, -uz);
  if (length <= srcSurface + dstSurface) return collapse((src.x + dst.x) / 2, (src.y + dst.y) / 2, (src.z + dst.z) / 2);
  const visible = length - srcSurface - dstSurface;
  const coneLengthAt = (surface: number) => Math.min(CONE_LENGTH + surface * CONE_LENGTH_ORB_SHARE, visible * 0.45);
  const baseRadiusAt = (surface: number) => Math.min(CONE_BASE_RADIUS_PER_ORB * surface, CONE_MAX_BASE_RADIUS);
  const srcCone = coneLengthAt(srcSurface);
  const dstCone = coneLengthAt(dstSurface);
  const ax = src.x + ux * srcSurface;
  const ay = src.y + uy * srcSurface;
  const az = src.z + uz * srcSurface;
  const bx = dst.x - ux * dstSurface;
  const by = dst.y - uy * dstSurface;
  const bz = dst.z - uz * dstSurface;
  next = put(out, next, ax + ux * srcCone, ay + uy * srcCone, az + uz * srcCone);
  next = put(out, next, bx - ux * dstCone, by - uy * dstCone, bz - uz * dstCone);
  if (coneOut) {
    putCone(coneOut, coneOffset, ax, ay, az, ux, uy, uz, baseRadiusAt(srcSurface), srcCone);
    putCone(coneOut, coneOffset + FLARE_FLOATS_PER_END, bx, by, bz, -ux, -uy, -uz, baseRadiusAt(dstSurface), dstCone);
  }
  return next;
}
