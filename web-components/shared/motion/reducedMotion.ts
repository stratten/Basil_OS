/** Whether the reader has asked the system for reduced motion. The one place the media query is written, so every animation in `shared/motion` and `shared/disclosure` reads the setting the same way. It is safe to call where there is no window, as in a server render or a test without `matchMedia`. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
