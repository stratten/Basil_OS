import * as THREE from 'three';

const scratchDirection = new THREE.Vector3();
const scratchPlane = new THREE.Plane();
const scratchRaycaster = new THREE.Raycaster();

/** The point under the pointer on the plane through the camera's target that faces the camera, or null when the pointer's ray never meets it. Zooming about this point keeps whatever is under the pointer, at the depth the user is looking at, under the pointer. `ndcX` and `ndcY` run from -1 to 1 across the view. */
export function pointerAnchorOnTargetPlane(
  camera: THREE.PerspectiveCamera,
  target: THREE.Vector3,
  ndcX: number,
  ndcY: number,
  out: THREE.Vector3,
): THREE.Vector3 | null {
  camera.updateMatrixWorld();
  scratchRaycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
  camera.getWorldDirection(scratchDirection);
  scratchPlane.setFromNormalAndCoplanarPoint(scratchDirection, target);
  return scratchRaycaster.ray.intersectPlane(scratchPlane, out);
}

/**
 * Moves the camera and its target together toward `anchor`, so the camera ends `factor` times closer to the target (a factor above 1 zooms in) and the anchor stays at the same place on screen: both points are scaled about the anchor, which leaves the view direction unchanged. The camera is never brought closer to the target than `minDistance` nor sent farther than `maxDistance`. Returns the factor actually applied.
 */
export function zoomTowardAnchor(
  cameraPosition: THREE.Vector3,
  target: THREE.Vector3,
  anchor: THREE.Vector3,
  factor: number,
  minDistance: number,
  maxDistance: number,
): number {
  const distance = cameraPosition.distanceTo(target);
  if (distance <= 0 || !Number.isFinite(factor) || factor <= 0) return 1;
  const desired = distance / factor;
  const clamped = Math.max(minDistance, Math.min(maxDistance, desired));
  const scale = clamped / distance;
  cameraPosition.sub(anchor).multiplyScalar(scale).add(anchor);
  target.sub(anchor).multiplyScalar(scale).add(anchor);
  return 1 / scale;
}
