/** The map's gravity: how strongly clusters are pulled toward the middle and toward each other. Lower gravity lets clusters fall further apart, higher gravity draws them closer. 1 is the layout's own spacing. Nothing here depends on the layout, so both the layout and the control can use it. */
export const DEFAULT_GRAVITY = 1;
export const MIN_GRAVITY = 0.25;
export const MAX_GRAVITY = 2;
export const GRAVITY_STEP = 0.05;

const STORAGE_KEY = 'basil.pensieve.constellationGravity';

/** A gravity the layout and the control can use: finite, within range, and rounded to the slider's step so the same setting always gives the same layout. */
export function clampGravity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_GRAVITY;
  const stepped = Math.round(value / GRAVITY_STEP) * GRAVITY_STEP;
  return Number(Math.min(MAX_GRAVITY, Math.max(MIN_GRAVITY, stepped)).toFixed(2));
}

/** How much of the layout's usual clear space between clusters a gravity leaves. It grows without limit as gravity falls, and shrinks to a sliver, never to nothing, as gravity rises toward its top. */
export function spacingForGravity(gravity: number): number {
  const g = clampGravity(gravity);
  return g <= DEFAULT_GRAVITY ? DEFAULT_GRAVITY / g : Math.max(0.15, 2 - g);
}

/** The text on the chip and slider: always two decimals, such as "1.00", so the chip is the same width wherever the slider is. */
export function formatGravity(gravity: number): string {
  return clampGravity(gravity).toFixed(2);
}

/** The gravity chosen on this device last time, or the default. Nothing here syncs between devices. */
export function loadGravity(): number {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === null ? DEFAULT_GRAVITY : clampGravity(Number(stored));
  } catch {
    return DEFAULT_GRAVITY;
  }
}

export function saveGravity(gravity: number): void {
  try {
    const clamped = clampGravity(gravity);
    if (clamped === DEFAULT_GRAVITY) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, String(clamped));
  } catch {
    // Storage can be unavailable or full. The setting still applies for this session.
  }
}
