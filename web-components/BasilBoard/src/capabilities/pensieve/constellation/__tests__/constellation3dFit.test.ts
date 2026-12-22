import { describe, expect, it } from 'vitest';
import { fitCameraToPoints } from '../constellation3dFit';

describe('fitCameraToPoints', () => {
  it('has nothing to fit for an empty map', () => {
    expect(fitCameraToPoints([], 42, 1.5)).toBeNull();
  });

  it('centers on the middle of the points and backs off far enough to see the farthest of them', () => {
    const points = [
      { x: -30, y: 2, z: 0, radius: 1 },
      { x: 50, y: -6, z: 12, radius: 1 },
      { x: 4, y: 0, z: -40, radius: 2 },
    ];
    const fit = fitCameraToPoints(points, 42, 1.6);
    expect(fit).not.toBeNull();
    const { center, distance } = fit as NonNullable<typeof fit>;
    expect(center.x).toBeCloseTo(10, 6);
    expect(center.z).toBeCloseTo(-14, 6);
    // Every point's angle off the line of sight, seen from the camera, is inside the narrower field of view.
    const halfAngle = ((42 * Math.PI) / 180) / 2;
    for (const point of points) {
      const lateral = Math.hypot(point.x - center.x, point.y - center.y, point.z - center.z) + point.radius;
      expect(Math.atan(lateral / distance)).toBeLessThan(halfAngle);
    }
  });

  it('backs off farther in a narrow pane than a wide one for the same points', () => {
    const points = [{ x: -50, y: 0, z: 0, radius: 1 }, { x: 50, y: 0, z: 0, radius: 1 }];
    const wide = fitCameraToPoints(points, 42, 2) as NonNullable<ReturnType<typeof fitCameraToPoints>>;
    const narrow = fitCameraToPoints(points, 42, 0.6) as NonNullable<ReturnType<typeof fitCameraToPoints>>;
    expect(narrow.distance).toBeGreaterThan(wide.distance);
  });
});
