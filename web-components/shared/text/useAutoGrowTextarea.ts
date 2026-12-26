import { useLayoutEffect, type DependencyList, type RefObject } from 'react';

export interface AutoGrowTextareaOptions {
  /** The shortest the box ever is, in pixels. */
  minHeight?: number;
  /** The tallest the box grows before it scrolls, in pixels. */
  maxHeight?: number;
  /** Anything besides the value that can change the needed height, such as whether the box is currently visible. */
  deps?: DependencyList;
}

const MIRRORED_STYLES = [
  'boxSizing',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'textTransform',
  'wordSpacing',
  'textIndent',
] as const;

/** The height a textarea needs to show its whole placeholder, wrapped at the textarea's current width. A textarea's own `scrollHeight` ignores the placeholder, so an empty box sized from it clips a placeholder that wraps to a second line at a narrow width or a large zoom. Returns 0 when there is no placeholder. */
export function measurePlaceholderHeight(textarea: HTMLTextAreaElement): number {
  const placeholder = textarea.placeholder;
  if (!placeholder) return 0;
  const computed = window.getComputedStyle(textarea);
  const mirror = document.createElement('div');
  mirror.setAttribute('aria-hidden', 'true');
  const mirrorStyle = mirror.style;
  for (const name of MIRRORED_STYLES) {
    mirrorStyle[name] = computed[name];
  }
  mirrorStyle.position = 'absolute';
  mirrorStyle.visibility = 'hidden';
  mirrorStyle.pointerEvents = 'none';
  mirrorStyle.top = '0';
  mirrorStyle.left = '0';
  mirrorStyle.height = 'auto';
  mirrorStyle.width = `${textarea.getBoundingClientRect().width}px`;
  mirrorStyle.whiteSpace = 'pre-wrap';
  mirrorStyle.overflowWrap = 'break-word';
  mirror.textContent = placeholder;
  document.body.appendChild(mirror);
  const height = mirror.offsetHeight;
  mirror.remove();
  return height;
}

/** Sizes the textarea to its text, or to its whole placeholder while it is empty, between `minHeight` and `maxHeight`. Re-measures when the box's width changes, so a zoom change or a resized sidebar that rewraps the placeholder is picked up. */
export function useAutoGrowTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  { minHeight = 38, maxHeight = 160, deps = [] }: AutoGrowTextareaOptions = {},
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;

    const resize = () => {
      el.style.height = 'auto';
      const contentHeight = value === '' ? Math.max(el.scrollHeight, measurePlaceholderHeight(el)) : el.scrollHeight;
      el.style.height = `${Math.min(Math.max(contentHeight, minHeight), maxHeight)}px`;
    };
    resize();

    if (typeof ResizeObserver === 'undefined') return undefined;
    let lastWidth = el.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const width = el.getBoundingClientRect().width;
      if (width === lastWidth) return;
      lastWidth = width;
      resize();
    });
    observer.observe(el);
    return () => observer.disconnect();
    // The extra dependencies are the caller's own list of what else changes the needed height.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, value, minHeight, maxHeight, ...deps]);
}
