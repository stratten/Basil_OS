/** Port of `DetachedAgentTaskWindowPlacement`. Electron rectangles are top-left origin with y growing downward, so AppKit's `maxY` (top edge) is `y` here and its `minY` (bottom edge) is `y + height`. */
export interface PlacementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const GAP = 24;
const CASCADE_STEP = 28;

export const DETACHED_AGENT_TASK_WINDOW_SIZE = Object.freeze({ width: 560, height: 400 });

function rawCandidates(width: number, height: number, source: PlacementRect): PlacementRect[] {
  const right = source.x + source.width + GAP;
  const left = source.x - width - GAP;
  const topAligned = source.y;
  const bottomAligned = source.y + source.height - height;
  const baseOrigins = [
    { x: right, y: topAligned },
    { x: left, y: topAligned },
    { x: right, y: bottomAligned },
    { x: left, y: bottomAligned },
  ];
  const cascadeOffsets = [
    { x: 0, y: 0 },
    { x: CASCADE_STEP, y: CASCADE_STEP },
    { x: -CASCADE_STEP, y: -CASCADE_STEP },
    { x: CASCADE_STEP * 2, y: CASCADE_STEP * 2 },
    { x: -CASCADE_STEP * 2, y: -CASCADE_STEP * 2 },
  ];
  return cascadeOffsets.flatMap((offset) =>
    baseOrigins.map((origin) => ({ x: origin.x + offset.x, y: origin.y + offset.y, width, height })),
  );
}

function clamp(frame: PlacementRect, visible: PlacementRect): PlacementRect {
  const width = Math.min(frame.width, visible.width);
  const height = Math.min(frame.height, visible.height);
  return {
    x: Math.min(Math.max(frame.x, visible.x), visible.x + visible.width - width),
    y: Math.min(Math.max(frame.y, visible.y), visible.y + visible.height - height),
    width,
    height,
  };
}

function overlapArea(frame: PlacementRect, occupied: PlacementRect[]): number {
  return occupied.reduce((total, other) => {
    const w = Math.min(frame.x + frame.width, other.x + other.width) - Math.max(frame.x, other.x);
    const h = Math.min(frame.y + frame.height, other.y + other.height) - Math.max(frame.y, other.y);
    return total + Math.max(0, w) * Math.max(0, h);
  }, 0);
}

function distance(a: PlacementRect, b: PlacementRect): number {
  return Math.hypot(a.x + a.width / 2 - (b.x + b.width / 2), a.y + a.height / 2 - (b.y + b.height / 2));
}

export function detachedAgentTaskWindowFrame(
  size: { width: number; height: number },
  source: PlacementRect,
  visible: PlacementRect,
  occupied: PlacementRect[],
): PlacementRect {
  const width = Math.min(size.width, visible.width);
  const height = Math.min(size.height, visible.height);
  const candidates = rawCandidates(width, height, source).map((c) => clamp(c, visible));
  const collisionFree = candidates.find((c) => overlapArea(c, occupied) === 0);
  if (collisionFree) return collisionFree;
  let best: PlacementRect | null = null;
  for (const candidate of candidates) {
    if (!best) {
      best = candidate;
      continue;
    }
    const a = overlapArea(candidate, occupied);
    const b = overlapArea(best, occupied);
    if (a < b || (a === b && distance(candidate, source) < distance(best, source))) best = candidate;
  }
  return best ?? clamp({ x: source.x, y: source.y, width, height }, visible);
}
