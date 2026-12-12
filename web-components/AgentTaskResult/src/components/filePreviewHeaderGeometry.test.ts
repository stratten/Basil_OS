import { describe, expect, it } from 'vitest';
import {
  FILE_PREVIEW_COMPACT_WIDTH_PX,
  measureFilePreviewCollapsedSize,
  measureFilePreviewDragGeometry,
} from './filePreviewHeaderGeometry';

function rect(left: number, right: number): DOMRect {
  return { left, right, top: 0, bottom: 0, width: right - left, height: 0, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
}

function buildHeader({ controlsRight, actionsLeft, offsetHeight }: { controlsRight: number; actionsLeft: number; offsetHeight: number }): HTMLElement {
  const header = document.createElement('header');
  Object.defineProperty(header, 'offsetHeight', { value: offsetHeight });
  const controls = document.createElement('div');
  controls.setAttribute('data-file-preview-controls', '');
  controls.getBoundingClientRect = () => rect(0, controlsRight);
  const actions = document.createElement('div');
  actions.setAttribute('data-file-preview-actions', '');
  actions.getBoundingClientRect = () => rect(actionsLeft, actionsLeft + 90);
  header.append(controls, actions);
  return header;
}

describe('measureFilePreviewDragGeometry', () => {
  it('protects only the window buttons on the left and the file actions on the right, however wide the window is', () => {
    const header = buildHeader({ controlsRight: 94, actionsLeft: 700, offsetHeight: 54 });

    expect(measureFilePreviewDragGeometry(header, { width: 880, height: 680 }, false)).toEqual({
      height: 54,
      interactiveRanges: [{ start: 0, end: 96 }, { start: 698, end: 880 }],
    });
  });

  it('still leaves a draggable gap at the narrowest window, where the old fixed widths left almost none', () => {
    const header = buildHeader({ controlsRight: 94, actionsLeft: 300, offsetHeight: 54 });

    const { interactiveRanges } = measureFilePreviewDragGeometry(header, { width: 400, height: 300 }, false);

    const draggable = interactiveRanges[1].start - interactiveRanges[0].end;
    expect(draggable).toBeGreaterThan(100);
  });

  it('drags across the header height only while expanded, and the whole bar while collapsed', () => {
    const header = buildHeader({ controlsRight: 94, actionsLeft: 300, offsetHeight: 54 });

    expect(measureFilePreviewDragGeometry(header, { width: 360, height: 640 }, false).height).toBe(54);
    expect(measureFilePreviewDragGeometry(header, { width: 360, height: 64 }, true).height).toBe(64);
  });

  it('keeps every range inside the window', () => {
    const header = buildHeader({ controlsRight: 94, actionsLeft: 380, offsetHeight: 54 });

    for (const range of measureFilePreviewDragGeometry(header, { width: 300, height: 300 }, false).interactiveRanges) {
      expect(range.start).toBeGreaterThanOrEqual(0);
      expect(range.end).toBeLessThanOrEqual(300);
      expect(range.end).toBeGreaterThan(range.start);
    }
  });

  it('reports no ranges for a header with no controls, so nothing is left inert', () => {
    const header = document.createElement('header');
    Object.defineProperty(header, 'offsetHeight', { value: 54 });

    expect(measureFilePreviewDragGeometry(header, { width: 400, height: 300 }, false).interactiveRanges).toEqual([]);
  });
});

describe('measureFilePreviewCollapsedSize', () => {
  it('collapses to a header-high bar at the compact width', () => {
    const header = buildHeader({ controlsRight: 94, actionsLeft: 300, offsetHeight: 54 });

    expect(measureFilePreviewCollapsedSize(header, 1)).toEqual({ width: FILE_PREVIEW_COMPACT_WIDTH_PX, height: 64 });
  });

  it('grows with the text size, so enlarged text is not cut off', () => {
    const header = buildHeader({ controlsRight: 94, actionsLeft: 300, offsetHeight: 80 });

    const size = measureFilePreviewCollapsedSize(header, 1.5);

    expect(size.width).toBeGreaterThan(FILE_PREVIEW_COMPACT_WIDTH_PX);
    expect(size.height).toBeGreaterThanOrEqual(88);
  });

  it('falls back to the floor when the header is not mounted', () => {
    expect(measureFilePreviewCollapsedSize(null, 1)).toEqual({ width: FILE_PREVIEW_COMPACT_WIDTH_PX, height: 64 });
  });
});
