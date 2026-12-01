import { HOST_THEME_APPLIED_EVENT } from './hostThemeSignal';
import { normalizeTextScale } from './webTheme';

/**
 * Window sizing that follows the app-wide text size.
 *
 * `--text-scale` multiplies font sizes and line heights, but the native window a page reports its size for does not grow by itself, so a fixed-size window keeps its 100% footprint while its text gets larger and the last line is cut off or the text overflows sideways. A window's reported extent is therefore multiplied by `windowScaleFor(scale)`.
 * The multiplier never shrinks a window below its 100% size: the 90% step already fits the base size, and a smaller window would only crowd the fixed-size controls (icons, buttons, bubbles) that do not scale with text.
 */

/** The current text size multiplier published on the page, or 1 when the host has not set one. */
export function readTextScale(): number {
  if (typeof document === 'undefined') return 1;
  const raw = Number.parseFloat(document.documentElement.style.getPropertyValue('--text-scale'));
  return normalizeTextScale(raw) ?? 1;
}

/** The factor a window's base size is multiplied by: the text scale, but never below 1. */
export function windowScaleFor(scale: number): number {
  return Math.max(1, normalizeTextScale(scale) ?? 1);
}

/** A window extent in points, scaled for the text size and rounded to a whole point. Reads the page's current scale when none is given. */
export function scaleWindowExtent(basePx: number, scale: number = readTextScale()): number {
  return Math.round(basePx * windowScaleFor(scale));
}

/** Calls `listener` each time the host's theme is applied, which is when the text size can have changed. Returns the unsubscribe function. */
export function subscribeTextScale(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(HOST_THEME_APPLIED_EVENT, listener);
  return () => window.removeEventListener(HOST_THEME_APPLIED_EVENT, listener);
}
