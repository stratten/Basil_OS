/** Where to put the camera so every point is in view. */
export interface CameraFit {
  center: { x: number; y: number; z: number };
  /** How far from `center` the camera must be, along whatever direction it looks from. */
  distance: number;
}

/** Room kept around the outermost spheres, as a share of the fitted size. */
const FIT_MARGIN = 1.12;

/** The camera distance at which a sphere around all the points just fits the narrower of the camera's two fields of view. `radius` is each point's own size, added to its distance from the middle. */
export function fitCameraToPoints(
  points: ReadonlyArray<{ x: number; y: number; z: number; radius: number }>,
  verticalFovDegrees: number,
  aspect: number,
): CameraFit | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
    minZ = Math.min(minZ, point.z);
    maxZ = Math.max(maxZ, point.z);
  }
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
  let reach = 0;
  for (const point of points) {
    reach = Math.max(reach, Math.hypot(point.x - center.x, point.y - center.y, point.z - center.z) + point.radius);
  }
  const vertical = (verticalFovDegrees * Math.PI) / 180;
  const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * Math.max(0.1, aspect));
  const narrower = Math.min(vertical, horizontal);
  return { center, distance: (reach * FIT_MARGIN) / Math.sin(narrower / 2) };
}
