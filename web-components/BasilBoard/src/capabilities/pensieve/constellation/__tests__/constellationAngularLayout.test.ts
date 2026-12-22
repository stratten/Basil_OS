import { describe, expect, it } from 'vitest';
import { circularMean, normalizeAngle, spreadAngles } from '../constellationAngularLayout';

const angularDistance = (a: number, b: number) => {
  const diff = Math.abs(normalizeAngle(a) - normalizeAngle(b));
  return Math.min(diff, Math.PI * 2 - diff);
};

describe('constellationAngularLayout', () => {
  it('averages directions across the wrap point instead of averaging raw numbers', () => {
    const mean = circularMean([Math.PI * 2 - 0.1, 0.1]);
    expect(mean).not.toBeNull();
    expect(angularDistance(mean as number, 0)).toBeLessThan(1e-9);
    expect(circularMean([0, Math.PI])).toBeNull();
    expect(circularMean([])).toBeNull();
  });

  it('keeps well-separated desired angles exactly where they are', () => {
    const desired = [0.2, 2.1, 4.4];
    const placed = spreadAngles(desired, 0.3);
    placed.forEach((angle, idx) => expect(angularDistance(angle, desired[idx])).toBeLessThan(1e-9));
  });

  it('pushes crowded items apart by the minimum gap while preserving their circular order', () => {
    const desired = [1.0, 1.01, 1.02, 1.03];
    const placed = spreadAngles(desired, 0.2);
    const sorted = [...placed].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(0.2 - 1e-6);
    }
    expect(placed[0]).toBeLessThan(placed[1]);
    expect(placed[2]).toBeLessThan(placed[3]);
    const center = circularMean(placed) as number;
    expect(angularDistance(center, 1.015)).toBeLessThan(0.01);
  });

  it('handles groups that straddle the zero angle and saturated rings', () => {
    const straddle = spreadAngles([Math.PI * 2 - 0.01, 0.01], 0.4);
    expect(angularDistance(straddle[0], straddle[1])).toBeGreaterThanOrEqual(0.4 - 1e-6);
    expect(angularDistance(circularMean(straddle) as number, 0)).toBeLessThan(0.01);

    const saturated = spreadAngles(Array.from({ length: 8 }, () => 0.5), 1);
    const sorted = [...saturated].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i] - sorted[i - 1]).toBeCloseTo((Math.PI * 2) / 8, 6);
    }
    expect(spreadAngles([], 0.3)).toEqual([]);
  });
});
