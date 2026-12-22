import { describe, expect, it, vi } from 'vitest';

const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
vi.mock('electron', () => ({ screen: { getDisplayMatching: () => ({ workArea }) } }));

import { applyWindowCollapse, type CollapsibleWindow } from './windowCollapse';
import type { Rect } from '../../shared/windowCollapseGeometry';

function fakeWindow(bounds: Rect): CollapsibleWindow & { bounds: Rect } {
  const state = { bounds, min: [300, 300], max: [0, 0] };
  const win = {
    getBounds: () => ({ ...state.bounds }),
    getMinimumSize: () => state.min,
    getMaximumSize: () => state.max,
    setMinimumSize: (w: number, h: number) => (state.min = [w, h]),
    setMaximumSize: (w: number, h: number) => (state.max = [w, h]),
  };
  return {
    spec: { compactSize: { width: 300, height: 68 } } as CollapsibleWindow['spec'],
    browserWindow: win as unknown as CollapsibleWindow['browserWindow'],
    collapsed: false,
    collapseState: null,
    get bounds() {
      return state.bounds;
    },
    set bounds(next: Rect) {
      state.bounds = next;
    },
  };
}

function collapseThenExpand(record: ReturnType<typeof fakeWindow>, expandOptions: Parameters<typeof applyWindowCollapse>[3]): Rect {
  const glide = (target: Rect) => (record.bounds = target);
  applyWindowCollapse(record, true, { width: 300, height: 68 }, {}, 1, glide);
  applyWindowCollapse(record, false, undefined, expandOptions, 1, glide);
  return record.bounds;
}

describe('applyWindowCollapse', () => {
  it('resets the native maximum with a finite size before restoring an unlimited one, so zoom can fill the screen again', () => {
    const record = fakeWindow({ x: 100, y: 100, width: 800, height: 600 });
    const maxima: number[][] = [];
    const win = record.browserWindow as unknown as { setMaximumSize: (w: number, h: number) => void };
    const recordMaximum = win.setMaximumSize;
    win.setMaximumSize = (w, h) => {
      maxima.push([w, h]);
      recordMaximum(w, h);
    };
    collapseThenExpand(record, {});
    expect(maxima).toEqual([[300, 68], [1_000_000, 1_000_000], [0, 0]]);
    expect(record.browserWindow.getMaximumSize()).toEqual([0, 0]);
  });

  it('restores an unmoved window to its exact frame', () => {
    const original = { x: 1400, y: 200, width: 480, height: 600 };
    expect(collapseThenExpand(fakeWindow(original), {})).toEqual(original);
  });

  it('restores an unmoved result widget near the right edge exactly, even with the page-measured expanded size', () => {
    const original = { x: 1400, y: 200, width: 480, height: 600 };
    expect(collapseThenExpand(fakeWindow(original), { overrideExpandedSize: { width: 480, height: 600 } })).toEqual(original);
  });

  it('keeps an override expansion on the window screen instead of spilling onto the next display', () => {
    const record = fakeWindow({ x: 1400, y: 200, width: 480, height: 600 });
    const glide = (target: Rect) => (record.bounds = target);
    applyWindowCollapse(record, true, { width: 300, height: 68 }, {}, 1, glide);
    record.bounds = { ...record.bounds, x: 1610 };
    applyWindowCollapse(record, false, undefined, { overrideExpandedSize: { width: 480, height: 600 } }, 1, glide);
    expect(record.bounds.x + record.bounds.width).toBeLessThanOrEqual(workArea.width);
    expect(record.bounds.width).toBe(480);
  });

  it('treats a re-measured compact size as unmoved', () => {
    const original = { x: 1400, y: 200, width: 480, height: 600 };
    const record = fakeWindow(original);
    const glide = (target: Rect) => (record.bounds = target);
    applyWindowCollapse(record, true, { width: 300, height: 68 }, {}, 1, glide);
    applyWindowCollapse(record, true, { width: 320, height: 72 }, {}, 1, glide);
    applyWindowCollapse(record, false, undefined, { overrideExpandedSize: { width: 480, height: 600 } }, 1, glide);
    expect(record.bounds).toEqual(original);
  });
});
