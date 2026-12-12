import { useEffect, useRef, type RefObject } from 'react';
import { scaleWindowExtent } from '@shared/theme/textScaleExtent';
import { WEBKIT_WINDOW_CHROME_FRAME_INSET_PX } from '@shared/windowChrome/webkitWindowChrome';
import { reportWidgetHeaderDragGeometry } from '../services/bridge';

/** A horizontal span of the header, in window coordinates, where a mouse-down must reach the page instead of starting a window drag. */
export interface FilePreviewInteractiveRange {
  start: number;
  end: number;
}

export interface FilePreviewDragGeometry {
  /** How far down from the top of the window a mouse-down drags it. */
  height: number;
  interactiveRanges: FilePreviewInteractiveRange[];
}

/** A little slack past a group of controls so a click on its edge still reaches the control. */
const CONTROLS_EDGE_SLACK_PX = 2;

/** The collapsed window is no wider than this at 100% text size, and no narrower than the floor. The native collapse also caps the width, so the cap here only keeps the request honest. */
export const FILE_PREVIEW_COMPACT_WIDTH_PX = 360;
const FILE_PREVIEW_COMPACT_MIN_HEIGHT_PX = 64;

function rangeOf(start: number, end: number): FilePreviewInteractiveRange[] {
  return end > start ? [{ start, end }] : [];
}

/**
 * Works out which part of the header can drag the window.
 *
 * Everything in the header drags except the two groups of controls: the window buttons on the left and the Open File and Show in Folder buttons on the right. The spans are measured from where those groups actually are, so the drag area is the real gap between them at any window width, instead of a fixed guess that ran out of room when the window was made narrow. A collapsed window is nothing but header, so all of its height drags.
 */
export function measureFilePreviewDragGeometry(
  header: HTMLElement,
  viewport: { width: number; height: number },
  isCollapsed: boolean,
): FilePreviewDragGeometry {
  const controls = header.querySelector<HTMLElement>('[data-file-preview-controls]');
  const actions = header.querySelector<HTMLElement>('[data-file-preview-actions]');
  const ranges: FilePreviewInteractiveRange[] = [];

  if (controls) {
    ranges.push(...rangeOf(0, controls.getBoundingClientRect().right + CONTROLS_EDGE_SLACK_PX));
  }
  if (actions) {
    const box = actions.getBoundingClientRect();
    ranges.push(...rangeOf(box.left - CONTROLS_EDGE_SLACK_PX, viewport.width));
  }

  return {
    height: isCollapsed ? viewport.height : header.offsetHeight,
    interactiveRanges: ranges.map(range => ({
      start: Math.max(0, Math.round(range.start)),
      end: Math.min(viewport.width, Math.round(range.end)),
    })),
  };
}

/** The size the window collapses to: a header-high bar. The header's own height already follows the text size; the width and the floor are 100%-text-size figures, so they scale with it. */
export function measureFilePreviewCollapsedSize(
  header: HTMLElement | null,
  textScale?: number,
): { width: number; height: number } {
  const headerHeight = header ? Math.ceil(header.offsetHeight) : 0;
  return {
    width: scaleWindowExtent(FILE_PREVIEW_COMPACT_WIDTH_PX, textScale),
    height: Math.max(
      scaleWindowExtent(FILE_PREVIEW_COMPACT_MIN_HEIGHT_PX, textScale),
      headerHeight + WEBKIT_WINDOW_CHROME_FRAME_INSET_PX * 2,
    ),
  };
}

/**
 * Tells the native window which part of the header drags it, now and whenever the header changes: the window being resized, the file changing the title, or the window collapsing or expanding.
 */
export function useFilePreviewHeaderDragGeometry(
  headerRef: RefObject<HTMLElement | null>,
  { isCollapsed, layoutKey }: { isCollapsed: boolean; layoutKey: string },
): void {
  const lastSentRef = useRef('');

  useEffect(() => {
    const header = headerRef.current;
    if (!header) return undefined;

    const report = () => {
      const geometry = measureFilePreviewDragGeometry(
        header,
        { width: window.innerWidth, height: window.innerHeight },
        isCollapsed,
      );
      const signature = JSON.stringify(geometry);
      if (signature === lastSentRef.current) return;
      lastSentRef.current = signature;
      reportWidgetHeaderDragGeometry(geometry.height, geometry.interactiveRanges);
    };

    report();
    window.addEventListener('resize', report);
    if (typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('resize', report);
    }
    const observer = new ResizeObserver(report);
    observer.observe(header);
    return () => {
      window.removeEventListener('resize', report);
      observer.disconnect();
    };
  }, [headerRef, isCollapsed, layoutKey]);
}
