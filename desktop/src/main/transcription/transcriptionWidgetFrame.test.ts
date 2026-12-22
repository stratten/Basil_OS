import { describe, expect, it } from 'vitest';
import { initialWidgetFrame, parseTranscriptionGeometry, savedPositionFor } from './transcriptionWidgetFrame';

const display = { id: 7, workArea: { x: 0, y: 25, width: 1440, height: 875 } };
const minimum = { width: 426, height: 200 };
const PRIMARY_HEIGHT = 900;

describe('parseTranscriptionGeometry', () => {
  it('reads the array encoding Swift writes and the object form', () => {
    expect(parseTranscriptionGeometry({ widget_size: [500, 320], widget_position: [10, 20, 7], is_widget_minimized: true })).toEqual({
      widgetSize: { width: 500, height: 320 },
      widgetPosition: { x: 10, y: 20, screenId: 7 },
      isMinimized: true,
    });
    expect(parseTranscriptionGeometry({ widget_size: { width: 450, height: 210 }, widget_position: { x: 1, y: 2, screen_id: 3 } })).toEqual({
      widgetSize: { width: 450, height: 210 },
      widgetPosition: { x: 1, y: 2, screenId: 3 },
      isMinimized: false,
    });
    expect(parseTranscriptionGeometry({ widget_size: ['a'], widget_position: null })).toEqual({ widgetSize: null, widgetPosition: null, isMinimized: false });
  });
});

describe('initialWidgetFrame', () => {
  it('opens at the top right, 20 points in, at no less than the full minimum', () => {
    const frame = initialWidgetFrame({ widgetSize: null, widgetPosition: null, isMinimized: false }, minimum, [display], display, PRIMARY_HEIGHT);
    expect(frame.bounds).toEqual({ x: 1440 - 426 - 20, y: 45, width: 426, height: 300 });
    expect(frame.savedFullSize).toEqual({ width: 426, height: 300 });
  });

  it('opens minimized at the mini size and keeps a saved full size to expand to', () => {
    const frame = initialWidgetFrame({ widgetSize: { width: 600, height: 400 }, widgetPosition: null, isMinimized: true }, minimum, [display], display, PRIMARY_HEIGHT);
    expect(frame.bounds.width).toBe(142);
    expect(frame.bounds.height).toBe(73);
    expect(frame.savedFullSize).toEqual({ width: 600, height: 400 });
    const tooSmall = initialWidgetFrame({ widgetSize: { width: 142, height: 73 }, widgetPosition: null, isMinimized: true }, minimum, [display], display, PRIMARY_HEIGHT);
    expect(tooSmall.savedFullSize).toBeNull();
  });

  it('round-trips a saved position through the bottom-left encoding and clamps it to the work area', () => {
    const bounds = { x: 300, y: 200, width: 500, height: 320 };
    const [x, y, screenId] = savedPositionFor(bounds, 7, PRIMARY_HEIGHT);
    expect([x, y, screenId]).toEqual([300, 900 - 520, 7]);
    const restored = initialWidgetFrame({ widgetSize: { width: 500, height: 320 }, widgetPosition: { x, y, screenId }, isMinimized: false }, minimum, [display], display, PRIMARY_HEIGHT);
    expect(restored.bounds).toEqual(bounds);
    const offscreen = initialWidgetFrame({ widgetSize: { width: 500, height: 320 }, widgetPosition: { x: 5000, y: -5000, screenId: 99 }, isMinimized: false }, minimum, [display], display, PRIMARY_HEIGHT);
    expect(offscreen.bounds).toEqual({ x: 940, y: 580, width: 500, height: 320 });
  });
});
