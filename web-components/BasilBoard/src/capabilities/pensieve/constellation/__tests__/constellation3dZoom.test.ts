import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { pointerAnchorOnTargetPlane, zoomTowardAnchor } from '../constellation3dZoom';

function makeCamera(position: THREE.Vector3, target: THREE.Vector3): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(42, 1.5, 0.5, 20000);
  camera.position.copy(position);
  camera.up.set(0, 1, 0);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  return camera;
}

function ndcOf(point: THREE.Vector3, camera: THREE.PerspectiveCamera): THREE.Vector3 {
  return point.clone().project(camera);
}

describe('pointerAnchorOnTargetPlane', () => {
  it('is the target itself for a pointer at the center of the view', () => {
    const target = new THREE.Vector3(1, 2, 3);
    const camera = makeCamera(new THREE.Vector3(0, 13, 27), target);
    const anchor = pointerAnchorOnTargetPlane(camera, target, 0, 0, new THREE.Vector3());
    expect(anchor).not.toBeNull();
    expect(anchor!.distanceTo(target)).toBeLessThan(1e-6);
  });

  it('is a point on the plane through the target that projects back to the pointer', () => {
    const target = new THREE.Vector3(0, 0, 0);
    const camera = makeCamera(new THREE.Vector3(0, 13, 27), target);
    const anchor = pointerAnchorOnTargetPlane(camera, target, 0.6, -0.4, new THREE.Vector3())!;
    const projected = ndcOf(anchor, camera);
    expect(projected.x).toBeCloseTo(0.6, 6);
    expect(projected.y).toBeCloseTo(-0.4, 6);
    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    expect(anchor.clone().sub(target).dot(forward)).toBeCloseTo(0, 6);
  });
});

describe('zoomTowardAnchor', () => {
  it('keeps the anchor at the same place on screen while zooming in', () => {
    const target = new THREE.Vector3(0, 0, 0);
    const position = new THREE.Vector3(0, 13, 27);
    const camera = makeCamera(position, target);
    const anchor = pointerAnchorOnTargetPlane(camera, target, -0.55, 0.35, new THREE.Vector3())!;
    const before = ndcOf(anchor, camera);

    const nextPosition = position.clone();
    const nextTarget = target.clone();
    const applied = zoomTowardAnchor(nextPosition, nextTarget, anchor, 1.6, 7, Infinity);
    expect(applied).toBeCloseTo(1.6, 6);
    expect(nextPosition.distanceTo(nextTarget)).toBeCloseTo(position.distanceTo(target) / 1.6, 6);

    const zoomed = makeCamera(nextPosition, nextTarget);
    const after = ndcOf(anchor, zoomed);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it('keeps the anchor fixed while zooming out, with no upper limit on the distance', () => {
    const target = new THREE.Vector3(2, -1, 0);
    const position = new THREE.Vector3(5, 20, 40);
    const camera = makeCamera(position, target);
    const anchor = pointerAnchorOnTargetPlane(camera, target, 0.8, 0.8, new THREE.Vector3())!;
    const before = ndcOf(anchor, camera);

    const nextPosition = position.clone();
    const nextTarget = target.clone();
    zoomTowardAnchor(nextPosition, nextTarget, anchor, 1 / 40, 7, Infinity);
    expect(nextPosition.distanceTo(nextTarget)).toBeCloseTo(position.distanceTo(target) * 40, 4);

    const zoomed = makeCamera(nextPosition, nextTarget);
    const after = ndcOf(anchor, zoomed);
    expect(after.x).toBeCloseTo(before.x, 5);
    expect(after.y).toBeCloseTo(before.y, 5);
  });

  it('stops at the closest allowed distance and reports the factor it really applied', () => {
    const target = new THREE.Vector3(0, 0, 0);
    const position = new THREE.Vector3(0, 0, 10);
    const anchor = new THREE.Vector3(1, 1, 0);
    const applied = zoomTowardAnchor(position, target, anchor, 100, 7, Infinity);
    expect(position.distanceTo(target)).toBeCloseTo(7, 6);
    expect(applied).toBeCloseTo(10 / 7, 6);
  });

  it('ignores a factor that is not a positive number', () => {
    const position = new THREE.Vector3(0, 0, 10);
    const target = new THREE.Vector3(0, 0, 0);
    expect(zoomTowardAnchor(position, target, new THREE.Vector3(), 0, 7, Infinity)).toBe(1);
    expect(zoomTowardAnchor(position, target, new THREE.Vector3(), Number.NaN, 7, Infinity)).toBe(1);
    expect(position.z).toBe(10);
  });
});
