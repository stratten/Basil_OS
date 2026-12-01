import { scaleWindowExtent } from '@shared/theme/textScaleExtent';

export const AMBIENT_COMPACT_MAX_WIDTH = 400;
export const AMBIENT_COMPACT_MIN_WIDTH = 220;
export const AMBIENT_COMPACT_MIN_HEIGHT = 64;

export interface CollapsedPanelSize {
  width: number;
  height: number;
}

// The measured header already follows the text size; the fixed floor and ceiling around it do not, so they scale above 100% text size.
export function resolveCollapsedPanelSize(
  intrinsicHeaderWidth: number,
  headerHeight: number,
  textScale?: number,
): CollapsedPanelSize {
  return {
    width: Math.min(
      scaleWindowExtent(AMBIENT_COMPACT_MAX_WIDTH, textScale),
      Math.max(scaleWindowExtent(AMBIENT_COMPACT_MIN_WIDTH, textScale), Math.ceil(intrinsicHeaderWidth)),
    ),
    height: Math.max(scaleWindowExtent(AMBIENT_COMPACT_MIN_HEIGHT, textScale), Math.ceil(headerHeight)),
  };
}

export function measureCollapsedPanelSize(
  header: HTMLElement | null,
  textScale?: number,
): CollapsedPanelSize {
  if (!header) {
    return {
      width: scaleWindowExtent(AMBIENT_COMPACT_MIN_WIDTH, textScale),
      height: scaleWindowExtent(AMBIENT_COMPACT_MIN_HEIGHT, textScale),
    };
  }
  const headerLeft = header.querySelector<HTMLElement>('[data-ambient-header-left]');
  const styles = getComputedStyle(header);
  const padding = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
  return resolveCollapsedPanelSize(
    (headerLeft?.scrollWidth ?? 0) + (Number.isFinite(padding) ? padding : 0),
    header.offsetHeight,
    textScale,
  );
}
