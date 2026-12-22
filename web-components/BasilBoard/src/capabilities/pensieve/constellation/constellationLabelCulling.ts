/** Greedy label collision culling for the 2D constellation. Labels keep a constant on-screen size (they are counter-scaled by 1/zoom), so the boxes below are computed in world units from screen-pixel sizes. Pure functions so the renderer stays free of layout state. */

export interface LabelCandidate {
  id: string;
  x: number;
  y: number;
  /** The node's body radius in world units; the label hangs below it. */
  radius: number;
  /** The label pill's on-screen width in pixels. */
  width: number;
  /** The label pill's on-screen height in pixels. */
  height: number;
  priority: number;
  /** A forced label is always shown (selected, hovered, connect source), even if it overlaps. */
  forced: boolean;
}

export interface LabelBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The on-screen gap between a node's edge and its label, in pixels. */
export const LABEL_GAP_PX = 8;
/** The minimum on-screen clearance between two shown labels, in pixels. */
export const LABEL_PADDING_PX = 3;

export function labelBox(candidate: LabelCandidate, zoom: number): LabelBox {
  const scale = 1 / Math.max(zoom, 0.01);
  const width = candidate.width * scale;
  const height = candidate.height * scale;
  const top = candidate.y + candidate.radius + LABEL_GAP_PX * scale;
  return {
    left: candidate.x - width / 2,
    top,
    right: candidate.x + width / 2,
    bottom: top + height,
  };
}

function boxesOverlap(a: LabelBox, b: LabelBox, padding: number): boolean {
  return a.left < b.right + padding && a.right + padding > b.left && a.top < b.bottom + padding && a.bottom + padding > b.top;
}

/** Returns the ids of the labels to show: forced labels first, then by descending priority (ties by id), skipping any that would overlap one already shown. */
export function selectVisibleLabels(candidates: readonly LabelCandidate[], zoom: number): Set<string> {
  const padding = LABEL_PADDING_PX / Math.max(zoom, 0.01);
  const ordered = [...candidates].sort((a, b) => {
    if (a.forced !== b.forced) return a.forced ? -1 : 1;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const shown = new Set<string>();
  const placed: LabelBox[] = [];
  for (const candidate of ordered) {
    const box = labelBox(candidate, zoom);
    if (!candidate.forced && placed.some((other) => boxesOverlap(box, other, padding))) continue;
    shown.add(candidate.id);
    placed.push(box);
  }
  return shown;
}

export interface LabelPriorityInput {
  isFocal: boolean;
  needsAttention: boolean;
  isHub: boolean;
  inSpotlight: boolean;
  degree: number;
  ring: number;
}

export function labelPriority(input: LabelPriorityInput): number {
  let score = Math.min(input.degree, 40);
  if (input.isFocal) score += 1000;
  if (input.inSpotlight) score += 500;
  if (input.needsAttention) score += 300;
  if (input.isHub) score += 200;
  score += Math.max(0, 4 - input.ring) * 10;
  return score;
}

/** The 2D map always spans this many world units vertically at zoom 1, whatever the pane's pixel height. */
export const BASE_VIEW_HEIGHT = 760;
/** The narrowest horizontal span, in world units at zoom 1, so a very narrow pane still shows a usable area. */
export const MIN_VIEW_WIDTH = 620;

/** Screen pixels per world unit for the 2D map. The viewBox spans a fixed world area and is fitted into the pane, so this changes with the pane size as well as the zoom; labels divide by it to keep one fixed on-screen size. */
export function mapScreenScale(viewportWidth: number, viewportHeight: number, zoom: number): number {
  const width = Math.max(1, viewportWidth);
  const height = Math.max(1, viewportHeight);
  const aspect = width / height;
  const fit = Math.min(width / Math.max(BASE_VIEW_HEIGHT * aspect, MIN_VIEW_WIDTH), height / BASE_VIEW_HEIGHT);
  return Math.max(0.05, fit * zoom);
}
