const TWO_PI = Math.PI * 2;

/** Passes of link-driven angle refinement; each pass re-aims nodes using the previous pass's placements. */
export const LAYOUT_REFINEMENT_PASSES = 4;

export function normalizeAngle(angle: number): number {
  const wrapped = angle % TWO_PI;
  return wrapped < 0 ? wrapped + TWO_PI : wrapped;
}

/** Weighted mean direction of a set of angles, or null when there are none or they cancel out. */
export function circularMean(angles: readonly number[], weights?: readonly number[]): number | null {
  let sumX = 0;
  let sumY = 0;
  angles.forEach((angle, idx) => {
    const weight = weights?.[idx] ?? 1;
    sumX += Math.cos(angle) * weight;
    sumY += Math.sin(angle) * weight;
  });
  if (Math.hypot(sumX, sumY) < 1e-6) return null;
  return Math.atan2(sumY, sumX);
}

/**
 * Places items on a circle as close as possible to their desired angles while keeping at least `minGap` radians between neighbors.
 * Circular order follows the desired angles, so items that want to sit near their links end up adjacent and connector crossings stay low.
 * Returns the final angles in the same order as `desired`.
 */
export function spreadAngles(desired: readonly number[], minGap: number): number[] {
  const count = desired.length;
  if (count === 0) return [];
  if (count === 1) return [normalizeAngle(desired[0])];

  const gap = Math.min(minGap, TWO_PI / count);
  const order = desired
    .map((angle, idx) => ({ idx, angle: normalizeAngle(angle) }))
    .sort((a, b) => a.angle - b.angle);

  // Start the sequence just after the widest empty arc so the unwrapped run does not split a tight group.
  let cut = 0;
  let widest = -1;
  for (let i = 0; i < count; i += 1) {
    const next = i === count - 1 ? order[0].angle + TWO_PI : order[i + 1].angle;
    const span = next - order[i].angle;
    if (span > widest) {
      widest = span;
      cut = (i + 1) % count;
    }
  }
  const rotated = [...order.slice(cut), ...order.slice(0, cut)];
  const base = rotated[0].angle;
  const wanted = rotated.map((entry) => (entry.angle < base ? entry.angle + TWO_PI : entry.angle));

  let placed: number[];
  if (gap * count >= TWO_PI * 0.98) {
    // Saturated ring: keep the order, space evenly, and rotate to the offset that best matches the desired angles.
    const step = TWO_PI / count;
    const offset = circularMean(wanted.map((angle, i) => angle - i * step)) ?? base;
    placed = wanted.map((_, i) => offset + i * step);
  } else {
    placed = [...wanted];
    for (let pass = 0; pass < 200; pass += 1) {
      let moved = false;
      for (let i = 1; i < count; i += 1) {
        const overlap = gap - (placed[i] - placed[i - 1]);
        if (overlap > 1e-9) {
          placed[i - 1] -= overlap / 2;
          placed[i] += overlap / 2;
          moved = true;
        }
      }
      const wrapOverlap = gap - (placed[0] + TWO_PI - placed[count - 1]);
      if (wrapOverlap > 1e-9) {
        placed[count - 1] -= wrapOverlap / 2;
        placed[0] += wrapOverlap / 2;
        moved = true;
      }
      if (!moved) break;
    }
  }

  const result = new Array<number>(count);
  rotated.forEach((entry, i) => {
    result[entry.idx] = normalizeAngle(placed[i]);
  });
  return result;
}
