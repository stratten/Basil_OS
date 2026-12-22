import * as THREE from 'three';

export interface ConstellationOrbitOptions {
  camera: THREE.PerspectiveCamera;
  /** Orbit pivot; shared with TrackballControls so zoom and pan stay consistent with rotation. */
  target: THREE.Vector3;
  prefersReducedMotion: boolean;
  /** Shorter viewport side in CSS px; rotation speed is normalized to it. */
  getViewportMinSide: () => number;
  /** Called whenever a pointer event queues motion that the render loop must consume. */
  onMotion: () => void;
}

export interface ConstellationOrbitController {
  /** Call from the canvas pointerdown handler. Cancels momentum and starts a drag for an unmodified primary button. */
  beginDrag: (event: PointerEvent) => void;
  stop: () => void;
  /** Applies queued drag and momentum for one frame; returns true while the orbit still needs frames. */
  advance: (dtSec: number) => boolean;
  dispose: () => void;
}

/**
 * Rotates the camera about the target in screen space: horizontal drag yaws around screen-up, vertical drag pitches around screen-right, with identical radians per pixel and no polar clamp.
 * TrackballControls' damped rotation injects synthetic momentum on frames without a pointer event, which judders whenever pointer and display rates differ, so rotation accumulates pointer deltas here and the render loop consumes them.
 */
export function createConstellationOrbit(options: ConstellationOrbitOptions): ConstellationOrbitController {
  const { camera, target, prefersReducedMotion, getViewportMinSide, onMotion } = options;
  const orbitEye = new THREE.Vector3();
  const screenUp = new THREE.Vector3();
  const screenRight = new THREE.Vector3();
  const yaw = new THREE.Quaternion();
  const pitch = new THREE.Quaternion();
  const samples: Array<{ t: number; dx: number; dy: number }> = [];
  let pointerId: number | null = null;
  let lastX = 0;
  let lastY = 0;
  let pendingX = 0;
  let pendingY = 0;
  let velocityX = 0;
  let velocityY = 0;

  const applyStep = (dxPx: number, dyPx: number) => {
    const radiansPerPx = (Math.PI * 1.15) / Math.max(1, getViewportMinSide());
    screenUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    screenRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    yaw.setFromAxisAngle(screenUp, -dxPx * radiansPerPx);
    pitch.setFromAxisAngle(screenRight, -dyPx * radiansPerPx);
    yaw.multiply(pitch);
    orbitEye.subVectors(camera.position, target).applyQuaternion(yaw);
    camera.up.copy(screenUp).applyQuaternion(yaw);
    camera.position.addVectors(target, orbitEye);
    camera.lookAt(target);
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    if (dx === 0 && dy === 0) return;
    pendingX += dx;
    pendingY += dy;
    const t = event.timeStamp;
    samples.push({ t, dx, dy });
    while (samples.length > 0 && t - samples[0].t > 100) samples.shift();
    onMotion();
  };

  const handlePointerEnd = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    const lastSample = samples[samples.length - 1];
    if (
      event.type === 'pointerup'
      && !prefersReducedMotion
      && lastSample
      && event.timeStamp - lastSample.t < 60
      && samples.length >= 2
    ) {
      const spanSec = Math.max(0.016, (lastSample.t - samples[0].t) / 1000);
      let sumX = 0;
      let sumY = 0;
      for (let i = 1; i < samples.length; i += 1) {
        sumX += samples[i].dx;
        sumY += samples[i].dy;
      }
      velocityX = sumX / spanSec;
      velocityY = sumY / spanSec;
      const speed = Math.hypot(velocityX, velocityY);
      const maxSpeed = 2600;
      if (speed > maxSpeed) {
        velocityX *= maxSpeed / speed;
        velocityY *= maxSpeed / speed;
      }
    }
    samples.length = 0;
    onMotion();
  };

  window.addEventListener('pointermove', handlePointerMove);
  window.addEventListener('pointerup', handlePointerEnd);
  window.addEventListener('pointercancel', handlePointerEnd);

  return {
    beginDrag(event) {
      velocityX = 0;
      velocityY = 0;
      if (event.button === 0 && !event.ctrlKey && pointerId === null) {
        pointerId = event.pointerId;
        lastX = event.clientX;
        lastY = event.clientY;
        samples.length = 0;
      }
    },

    stop() {
      pointerId = null;
      pendingX = 0;
      pendingY = 0;
      velocityX = 0;
      velocityY = 0;
      samples.length = 0;
    },

    advance(dtSec) {
      const orbitDt = Math.min(dtSec, 1 / 30);
      const followFraction = prefersReducedMotion ? 1 : 1 - Math.exp(-orbitDt / 0.028);
      let stepX = pendingX * followFraction;
      let stepY = pendingY * followFraction;
      pendingX -= stepX;
      pendingY -= stepY;
      if (Math.abs(pendingX) < 0.05 && Math.abs(pendingY) < 0.05) {
        stepX += pendingX;
        stepY += pendingY;
        pendingX = 0;
        pendingY = 0;
      }
      if (pointerId === null && (velocityX !== 0 || velocityY !== 0)) {
        stepX += velocityX * orbitDt;
        stepY += velocityY * orbitDt;
        const decay = Math.exp(-4.2 * orbitDt);
        velocityX *= decay;
        velocityY *= decay;
        if (Math.hypot(velocityX, velocityY) < 6) {
          velocityX = 0;
          velocityY = 0;
        }
      }
      if (stepX !== 0 || stepY !== 0) applyStep(stepX, stepY);
      return pointerId !== null || pendingX !== 0 || pendingY !== 0 || velocityX !== 0 || velocityY !== 0;
    },

    dispose() {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    },
  };
}
