export interface FrameSize {
  width: number;
  height: number;
}

export interface FrameRect extends FrameSize {
  x: number;
  y: number;
}

/** `WidgetPosition`: the panel's bottom-left origin in AppKit's global coordinates, whose y axis runs up from the bottom of the primary display. */
export interface SavedWidgetPosition {
  x: number;
  y: number;
  screenId: number;
}

export interface TranscriptionWidgetGeometry {
  widgetSize: FrameSize | null;
  widgetPosition: SavedWidgetPosition | null;
  isMinimized: boolean;
}

export interface WidgetDisplay {
  id: number;
  workArea: FrameRect;
}

export const MINIMIZED_WIDGET_SIZE: FrameSize = { width: 142, height: 73 };
export const DEFAULT_WIDGET_SIZE: FrameSize = { width: 400, height: 300 };
export const FALLBACK_EXPANDED_WIDGET_SIZE: FrameSize = { width: 500, height: 300 };
const EDGE_INSET = 20;

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** `WidgetSize` and `WidgetPosition` are encoded as arrays; an object form is accepted too. */
export function parseTranscriptionGeometry(settings: Record<string, unknown> | null | undefined): TranscriptionWidgetGeometry {
  const rawSize = settings?.widget_size;
  const rawPosition = settings?.widget_position;
  let widgetSize: FrameSize | null = null;
  if (Array.isArray(rawSize)) {
    const [width, height] = rawSize.map(finiteNumber);
    if (width !== null && height !== null && width !== undefined && height !== undefined) widgetSize = { width, height };
  } else if (rawSize && typeof rawSize === 'object') {
    const { width, height } = rawSize as Record<string, unknown>;
    const w = finiteNumber(width);
    const h = finiteNumber(height);
    if (w !== null && h !== null) widgetSize = { width: w, height: h };
  }
  let widgetPosition: SavedWidgetPosition | null = null;
  if (Array.isArray(rawPosition)) {
    const [x, y, screenId] = rawPosition.map(finiteNumber);
    if (x != null && y != null) widgetPosition = { x, y, screenId: screenId ?? 0 };
  } else if (rawPosition && typeof rawPosition === 'object') {
    const record = rawPosition as Record<string, unknown>;
    const x = finiteNumber(record.x);
    const y = finiteNumber(record.y);
    if (x !== null && y !== null) widgetPosition = { x, y, screenId: finiteNumber(record.screen_id ?? record.screenID) ?? 0 };
  }
  return { widgetSize, widgetPosition, isMinimized: settings?.is_widget_minimized === true };
}

export interface InitialWidgetFrame {
  bounds: FrameRect;
  /** The full widget's size, which a widget opened minimized expands back to; null uses the 500 x 300 fallback. */
  savedFullSize: FrameSize | null;
}

/** `TranscriptionWindowController.show()` sizing and placement, in Electron's top-left screen coordinates. */
export function initialWidgetFrame(
  geometry: TranscriptionWidgetGeometry,
  minimumFullSize: FrameSize,
  displays: WidgetDisplay[],
  fallbackDisplay: WidgetDisplay,
  primaryDisplayHeight: number,
): InitialWidgetFrame {
  const saved = geometry.widgetSize;
  let size: FrameSize;
  let savedFullSize: FrameSize | null = null;
  if (geometry.isMinimized) {
    size = MINIMIZED_WIDGET_SIZE;
    if (saved && saved.width >= minimumFullSize.width && saved.height >= minimumFullSize.height) savedFullSize = saved;
  } else {
    const base = saved ?? DEFAULT_WIDGET_SIZE;
    size = { width: Math.max(base.width, minimumFullSize.width), height: Math.max(base.height, minimumFullSize.height) };
    savedFullSize = size;
  }

  const position = geometry.widgetPosition;
  if (position) {
    const display = displays.find((candidate) => candidate.id === position.screenId) ?? fallbackDisplay;
    const area = display.workArea;
    const savedHeight = saved?.height ?? size.height;
    const topFromBottom = position.y + savedHeight;
    let y = primaryDisplayHeight - topFromBottom;
    let x = position.x;
    x = Math.min(Math.max(x, area.x), area.x + area.width - size.width);
    y = Math.min(Math.max(y, area.y), area.y + area.height - size.height);
    return { bounds: { x: Math.round(x), y: Math.round(y), ...size }, savedFullSize };
  }
  const area = fallbackDisplay.workArea;
  return {
    bounds: { x: Math.round(area.x + area.width - size.width - EDGE_INSET), y: Math.round(area.y + EDGE_INSET), ...size },
    savedFullSize,
  };
}

/** The `widget_position` Swift writes from `window.frame.origin`. */
export function savedPositionFor(bounds: FrameRect, screenId: number, primaryDisplayHeight: number): [number, number, number] {
  return [bounds.x, primaryDisplayHeight - (bounds.y + bounds.height), screenId];
}
