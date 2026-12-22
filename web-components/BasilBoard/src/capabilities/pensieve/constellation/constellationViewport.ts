import { BASE_VIEW_HEIGHT, MIN_VIEW_WIDTH } from './constellationLabelCulling';

export const MIN_ZOOM = 0.005;
export const MAX_ZOOM = 2.8;

export interface MapView {
  zoom: number;
  pan: { x: number; y: number };
}

export interface MapViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The size of the on-screen map element, in CSS pixels. */
export interface MapSize {
  width: number;
  height: number;
}

export function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

/** The part of the map the view shows, in map units: a fixed vertical span around the middle, widened to the pane's aspect ratio, divided by the zoom, and shifted by the pan. */
export function mapViewBox(view: MapView, aspect: number): MapViewBox {
  const height = BASE_VIEW_HEIGHT / view.zoom;
  const width = Math.max(BASE_VIEW_HEIGHT * aspect, MIN_VIEW_WIDTH) / view.zoom;
  return { x: -width / 2 - view.pan.x, y: -height / 2 - view.pan.y, width, height };
}

/** Pixels per map unit and the letterbox margins, for an SVG that fits its view box inside the element with "xMidYMid meet". */
function fitOf(box: MapViewBox, size: MapSize): { scale: number; offsetX: number; offsetY: number } {
  const scale = Math.min(size.width / box.width, size.height / box.height);
  return { scale, offsetX: (size.width - box.width * scale) / 2, offsetY: (size.height - box.height * scale) / 2 };
}

/** The map point under a screen point, given in pixels from the element's top left. */
export function mapPointAt(view: MapView, aspect: number, size: MapSize, screen: { x: number; y: number }): { x: number; y: number } {
  const box = mapViewBox(view, aspect);
  const { scale, offsetX, offsetY } = fitOf(box, size);
  return { x: box.x + (screen.x - offsetX) / scale, y: box.y + (screen.y - offsetY) / scale };
}

/** The view after zooming to `nextZoom` with the map point under `screen` staying exactly where it is on screen, so a zoom gesture closes in on what the pointer is over instead of the middle of the pane. */
export function zoomAboutPoint(view: MapView, nextZoom: number, aspect: number, size: MapSize, screen: { x: number; y: number }): MapView {
  const zoom = clampZoom(nextZoom);
  const anchor = mapPointAt(view, aspect, size, screen);
  const next = mapViewBox({ zoom, pan: view.pan }, aspect);
  const { scale, offsetX, offsetY } = fitOf(next, size);
  const x = anchor.x - (screen.x - offsetX) / scale;
  const y = anchor.y - (screen.y - offsetY) / scale;
  return { zoom, pan: { x: -(x + next.width / 2), y: -(y + next.height / 2) } };
}

/** How much one wheel event changes the zoom. A trackpad pinch arrives in Chromium as a wheel event with the control key held and small deltas, so it gets a larger factor than a mouse wheel or a two-finger scroll. The delta is capped so one fast flick cannot jump the whole range. */
export function wheelZoomFactor(event: { deltaY: number; deltaMode: number; ctrlKey: boolean }): number {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
  const delta = Math.max(-240, Math.min(240, event.deltaY * unit));
  return Math.exp(-delta * (event.ctrlKey ? 0.012 : 0.0016));
}

/** The space kept clear around the outermost items when the view is fitted to them, in map units, so their labels are not cut off at the edge. */
const FIT_PADDING = 90;

/** The view that shows every point, with its radius and some margin, as large as it can be. `zoom` is clamped to the allowed range; an empty map gives the default view. */
export function fitMapView(points: ReadonlyArray<{ x: number; y: number; radius: number }>, aspect: number): MapView {
  if (points.length === 0) return { zoom: 1, pan: { x: 0, y: 0 } };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x - point.radius);
    maxX = Math.max(maxX, point.x + point.radius);
    minY = Math.min(minY, point.y - point.radius);
    maxY = Math.max(maxY, point.y + point.radius);
  }
  const width = maxX - minX + FIT_PADDING * 2;
  const height = maxY - minY + FIT_PADDING * 2;
  const zoom = clampZoom(Math.min(Math.max(BASE_VIEW_HEIGHT * aspect, MIN_VIEW_WIDTH) / width, BASE_VIEW_HEIGHT / height));
  return { zoom, pan: { x: -(minX + maxX) / 2, y: -(minY + maxY) / 2 } };
}
