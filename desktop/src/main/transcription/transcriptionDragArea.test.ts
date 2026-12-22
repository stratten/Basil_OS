import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) } }));

import { isCompactWidgetHovered, TRANSCRIPTION_DRAG_AREA_CSS } from './transcriptionDragArea';

describe('TRANSCRIPTION_DRAG_AREA_CSS', () => {
  it('makes the compact widget a drag area and cuts its controls out', () => {
    expect(TRANSCRIPTION_DRAG_AREA_CSS).toContain('html:has(.transcription-widget--minimized) body');
    expect(TRANSCRIPTION_DRAG_AREA_CSS).toMatch(/\.transcription-widget--minimized button[^{]*\{[^}]*-webkit-app-region: no-drag/);
  });

  it('keeps the frame decoration layers out of drag-region resolution so they cannot re-cover the controls', () => {
    expect(TRANSCRIPTION_DRAG_AREA_CSS).toMatch(/\.basil-webkit-window-frame::before,[^{]*\.basil-webkit-window-frame::after\s*\{[^}]*-webkit-app-region: none/);
  });
});

describe('isCompactWidgetHovered', () => {
  const bounds = { x: 100, y: 100, width: 142, height: 73 };

  it('is true inside a compact window and false at its right and bottom edges', () => {
    expect(isCompactWidgetHovered(bounds, { x: 120, y: 120 })).toBe(true);
    expect(isCompactWidgetHovered(bounds, { x: 242, y: 120 })).toBe(false);
    expect(isCompactWidgetHovered(bounds, { x: 120, y: 173 })).toBe(false);
  });

  it('is false for the expanded widget', () => {
    expect(isCompactWidgetHovered({ ...bounds, width: 426 }, { x: 120, y: 120 })).toBe(false);
  });
});
