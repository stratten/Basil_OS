import { useEffect, useRef, type RefObject } from 'react';
import { reportWidgetHeaderDragGeometry } from '../../services/bridge';

/** A horizontal span of the header, in window coordinates, where a mouse-down must reach the page instead of starting a window drag. */
export interface HeaderInteractiveRange {
  start: number;
  end: number;
}

export interface HeaderDragGeometry {
  /** How far down from the top of the window a mouse-down drags it. */
  height: number;
  interactiveRanges: HeaderInteractiveRange[];
  /** How far down from the top of the window the interactive ranges reach. Below it the same horizontal span drags the window again, so text under the window controls (the collapsed task title and status) still moves the window when it is grabbed. Left out when the controls could not be measured, and the ranges then apply at every height. */
  interactiveHeight?: number;
}

/** The bubble at the right end of the header. It is not a control, so it drags the window like the rest of the header. */
const HEADER_BUBBLE_WIDTH_PX = 44;
/** The header-right box is this wide while Stop alone, or Pause with Stop, is showing (see .header-right in shell-and-sidebar.css). */
const HEADER_RIGHT_WIDTH_WITH_STOP_PX = 74;
const HEADER_RIGHT_WIDTH_WITH_PAUSE_PX = 102;
/** A little slack past the window controls so a click on their edge still reaches them. */
const CONTROLS_EDGE_SLACK_PX = 2;

function interactiveRangeOf(start: number, end: number): HeaderInteractiveRange[] {
  return end > start ? [{ start, end }] : [];
}

/**
 * Works out which part of the header can drag the window.
 *
 * The collapsed widget is nothing but header, so all of it drags. The expanded header drags across its own height only, which keeps the drag strip off the sidebar toggle below it.
 * The only spans that must stay clickable are the window controls on the left and, while a run is active, the Pause and Stop buttons that slide out to the left of the bubble on hover. Those buttons are hidden until hovered, so their span is sized for the open state, not the one measured now.
 */
export function measureHeaderDragGeometry(
  header: HTMLElement,
  viewport: { width: number; height: number },
  isCollapsed: boolean,
): HeaderDragGeometry {
  const controls = header.querySelector<HTMLElement>('[data-agent-task-header-controls]');
  const right = header.querySelector<HTMLElement>('[data-agent-task-header-bubble]');
  const ranges: HeaderInteractiveRange[] = [];
  let interactiveBottom = 0;

  if (controls) {
    const controlsRect = controls.getBoundingClientRect();
    ranges.push(...interactiveRangeOf(0, controlsRect.right + CONTROLS_EDGE_SLACK_PX));
    interactiveBottom = Math.max(interactiveBottom, controlsRect.bottom);
  }

  if (right?.classList.contains('has-stop-action')) {
    const openWidth = right.classList.contains('has-pause-action')
      ? HEADER_RIGHT_WIDTH_WITH_PAUSE_PX
      : HEADER_RIGHT_WIDTH_WITH_STOP_PX;
    const rightRect = right.getBoundingClientRect();
    ranges.push(...interactiveRangeOf(rightRect.right - openWidth, rightRect.right - HEADER_BUBBLE_WIDTH_PX));
    interactiveBottom = Math.max(interactiveBottom, rightRect.bottom);
  }

  const geometry: HeaderDragGeometry = {
    height: isCollapsed ? viewport.height : header.offsetHeight,
    interactiveRanges: ranges.map(range => ({
      start: Math.max(0, Math.round(range.start)),
      end: Math.min(viewport.width, Math.round(range.end)),
    })),
  };
  if (ranges.length > 0 && interactiveBottom > 0) {
    geometry.interactiveHeight = Math.round(interactiveBottom + CONTROLS_EDGE_SLACK_PX);
  }
  return geometry;
}

/**
 * Tells the native window which part of the header drags it, now and whenever the header changes: collapsing or expanding, a run starting or ending (Pause and Stop appear or go), or the window being resized.
 */
export function useHeaderDragGeometry(
  headerRef: RefObject<HTMLElement | null>,
  { enabled, isCollapsed, layoutKey }: { enabled: boolean; isCollapsed: boolean; layoutKey: string },
): void {
  const lastSentRef = useRef('');

  useEffect(() => {
    const header = headerRef.current;
    if (!enabled || !header) return;

    const report = () => {
      const geometry = measureHeaderDragGeometry(
        header,
        { width: window.innerWidth, height: window.innerHeight },
        isCollapsed,
      );
      const signature = JSON.stringify(geometry);
      if (signature === lastSentRef.current) return;
      lastSentRef.current = signature;
      reportWidgetHeaderDragGeometry(geometry.height, geometry.interactiveRanges, geometry.interactiveHeight);
    };

    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    observer.observe(header);
    return () => observer.disconnect();
  }, [headerRef, enabled, isCollapsed, layoutKey]);
}
