import { describe, expect, it } from 'vitest';
import { labelBox, labelPriority, mapScreenScale, selectVisibleLabels, type LabelCandidate } from '../constellationLabelCulling';

function candidate(id: string, x: number, y: number, overrides: Partial<LabelCandidate> = {}): LabelCandidate {
  return { id, x, y, radius: 10, width: 100, height: 28, priority: 0, forced: false, ...overrides };
}

describe('constellationLabelCulling', () => {
  it('keeps the higher-priority label when two overlap', () => {
    const shown = selectVisibleLabels([candidate('low', 0, 0, { priority: 1 }), candidate('high', 20, 0, { priority: 9 })], 1);
    expect(shown.has('high')).toBe(true);
    expect(shown.has('low')).toBe(false);
  });

  it('shows labels that do not overlap', () => {
    const shown = selectVisibleLabels([candidate('a', 0, 0), candidate('b', 400, 0)], 1);
    expect([...shown].sort()).toEqual(['a', 'b']);
  });

  it('always shows forced labels, even when they overlap a higher-priority one', () => {
    const shown = selectVisibleLabels([candidate('big', 0, 0, { priority: 99 }), candidate('picked', 10, 0, { forced: true })], 1);
    expect(shown.has('picked')).toBe(true);
  });

  it('reveals more labels as the user zooms in, because labels keep a constant screen size', () => {
    const items = [candidate('a', 0, 0, { priority: 2 }), candidate('b', 60, 0, { priority: 1 })];
    expect(selectVisibleLabels(items, 0.5).size).toBe(1);
    expect(selectVisibleLabels(items, 2.8).size).toBe(2);
  });

  it('breaks priority ties by id so the result is stable', () => {
    const first = selectVisibleLabels([candidate('b', 0, 0), candidate('a', 10, 0)], 1);
    const second = selectVisibleLabels([candidate('a', 10, 0), candidate('b', 0, 0)], 1);
    expect([...first]).toEqual(['a']);
    expect([...second]).toEqual(['a']);
  });

  it('scales the label box by the inverse of the zoom', () => {
    const box = labelBox(candidate('a', 0, 0), 2);
    expect(box.right - box.left).toBeCloseTo(50);
    expect(box.top).toBeCloseTo(10 + 4);
  });

  it('ranks focal and attention nodes above plain ones', () => {
    const base = { isHub: false, inSpotlight: false, degree: 1, ring: 2 };
    expect(labelPriority({ ...base, isFocal: true, needsAttention: false })).toBeGreaterThan(
      labelPriority({ ...base, isFocal: false, needsAttention: true }),
    );
    expect(labelPriority({ ...base, isFocal: false, needsAttention: true })).toBeGreaterThan(
      labelPriority({ ...base, isFocal: false, needsAttention: false }),
    );
  });

  it('handles an empty list', () => {
    expect(selectVisibleLabels([], 1).size).toBe(0);
  });
});

describe('mapScreenScale', () => {
  it('equals pane height over the 760-unit base span in a wide pane, so labels divided by it stay the same pixel size', () => {
    expect(mapScreenScale(1600, 760, 1)).toBeCloseTo(1, 5);
    expect(mapScreenScale(1600, 1520, 1)).toBeCloseTo(2, 5);
    expect(mapScreenScale(1600, 380, 1)).toBeCloseTo(0.5, 5);
  });

  it('multiplies by zoom', () => {
    expect(mapScreenScale(1600, 760, 2.5)).toBeCloseTo(2.5, 5);
    expect(mapScreenScale(1600, 760, 0.45)).toBeCloseTo(0.45, 5);
  });

  it('is limited by the width of a narrow pane and never reaches zero', () => {
    expect(mapScreenScale(310, 1520, 1)).toBeCloseTo(0.5, 5);
    expect(mapScreenScale(0, 0, 0)).toBeGreaterThan(0);
  });
});
