import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM, clampZoom, fitMapView, mapViewBox, mapPointAt, wheelZoomFactor, zoomAboutPoint, type MapView } from '../constellationViewport';

const SIZE = { width: 900, height: 600 };
const ASPECT = SIZE.width / SIZE.height;
const START: MapView = { zoom: 1, pan: { x: 0, y: 0 } };

describe('zoomAboutPoint', () => {
  it('keeps the map point under the pointer fixed on screen when zooming in', () => {
    const screen = { x: 700, y: 140 };
    const before = mapPointAt(START, ASPECT, SIZE, screen);
    const next = zoomAboutPoint(START, 2.2, ASPECT, SIZE, screen);
    const after = mapPointAt(next, ASPECT, SIZE, screen);
    expect(next.zoom).toBeCloseTo(2.2, 6);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it('keeps the point fixed when zooming out, and when the view is already panned and zoomed', () => {
    const view: MapView = { zoom: 1.7, pan: { x: -85, y: 40 } };
    const screen = { x: 120, y: 480 };
    const before = mapPointAt(view, ASPECT, SIZE, screen);
    const next = zoomAboutPoint(view, 0.31, ASPECT, SIZE, screen);
    const after = mapPointAt(next, ASPECT, SIZE, screen);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it('is the plain center zoom when the pointer is at the center of the pane', () => {
    const next = zoomAboutPoint(START, 1.5, ASPECT, SIZE, { x: SIZE.width / 2, y: SIZE.height / 2 });
    expect(next.pan.x).toBeCloseTo(0, 6);
    expect(next.pan.y).toBeCloseTo(0, 6);
  });

  it('stays correct in a narrow pane where the map is letterboxed', () => {
    const narrow = { width: 360, height: 700 };
    const aspect = narrow.width / narrow.height;
    const screen = { x: 90, y: 600 };
    const before = mapPointAt(START, aspect, narrow, screen);
    const next = zoomAboutPoint(START, 2, aspect, narrow, screen);
    const after = mapPointAt(next, aspect, narrow, screen);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it('clamps the zoom to the allowed range and still keeps the point fixed at the limit', () => {
    const screen = { x: 600, y: 100 };
    const out = zoomAboutPoint(START, 0, ASPECT, SIZE, screen);
    expect(out.zoom).toBe(MIN_ZOOM);
    const inn = zoomAboutPoint(START, 99, ASPECT, SIZE, screen);
    expect(inn.zoom).toBe(MAX_ZOOM);
    const before = mapPointAt(START, ASPECT, SIZE, screen);
    const after = mapPointAt(inn, ASPECT, SIZE, screen);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });
});

describe('clampZoom', () => {
  it('limits the zoom to the allowed range', () => {
    expect(clampZoom(-5)).toBe(MIN_ZOOM);
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(50)).toBe(MAX_ZOOM);
  });
});

describe('wheelZoomFactor', () => {
  it('zooms in for a scroll up and out for a scroll down, by opposite factors', () => {
    const inFactor = wheelZoomFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false });
    const outFactor = wheelZoomFactor({ deltaY: 100, deltaMode: 0, ctrlKey: false });
    expect(inFactor).toBeGreaterThan(1);
    expect(outFactor).toBeLessThan(1);
    expect(inFactor * outFactor).toBeCloseTo(1, 6);
  });

  it('makes a small trackpad scroll a small change, and a pinch stronger than a scroll of the same size', () => {
    const scroll = wheelZoomFactor({ deltaY: -4, deltaMode: 0, ctrlKey: false });
    const pinch = wheelZoomFactor({ deltaY: -4, deltaMode: 0, ctrlKey: true });
    expect(scroll).toBeGreaterThan(1);
    expect(scroll).toBeLessThan(1.01);
    expect(pinch).toBeGreaterThan(scroll);
  });

  it('treats line-based deltas as larger than pixel deltas and caps a huge flick', () => {
    expect(wheelZoomFactor({ deltaY: -3, deltaMode: 1, ctrlKey: false })).toBeGreaterThan(wheelZoomFactor({ deltaY: -3, deltaMode: 0, ctrlKey: false }));
    expect(wheelZoomFactor({ deltaY: -100000, deltaMode: 0, ctrlKey: false })).toBe(wheelZoomFactor({ deltaY: -240, deltaMode: 0, ctrlKey: false }));
  });
});

describe('fitMapView', () => {
  it('returns the default view for an empty map', () => {
    expect(fitMapView([], ASPECT)).toEqual({ zoom: 1, pan: { x: 0, y: 0 } });
  });

  it('shows every point, with its radius, inside the view box however far the map spreads and wherever its middle is', () => {
    const spreads = [
      [{ x: 900, y: -40, radius: 20 }, { x: -1400, y: 300, radius: 10 }, { x: 100, y: 1100, radius: 30 }],
      [{ x: 3, y: 2, radius: 10 }],
      [{ x: 600, y: 600, radius: 25 }, { x: 700, y: 640, radius: 25 }],
    ];
    for (const points of spreads) {
      const view = fitMapView(points, ASPECT);
      const box = mapViewBox(view, ASPECT);
      for (const point of points) {
        expect(point.x - point.radius).toBeGreaterThanOrEqual(box.x);
        expect(point.x + point.radius).toBeLessThanOrEqual(box.x + box.width);
        expect(point.y - point.radius).toBeGreaterThanOrEqual(box.y);
        expect(point.y + point.radius).toBeLessThanOrEqual(box.y + box.height);
      }
    }
  });

  it('zooms out for a wide map and in for a small one, within the zoom limits', () => {
    const wide = fitMapView([{ x: -4000, y: 0, radius: 10 }, { x: 4000, y: 0, radius: 10 }], ASPECT);
    const small = fitMapView([{ x: -100, y: 0, radius: 10 }, { x: 100, y: 0, radius: 10 }], ASPECT);
    expect(wide.zoom).toBeLessThan(1);
    expect(small.zoom).toBeGreaterThan(1);
    expect(wide.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    expect(small.zoom).toBeLessThanOrEqual(MAX_ZOOM);
  });
});
