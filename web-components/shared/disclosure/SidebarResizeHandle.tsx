import type { KeyboardEventHandler, MouseEventHandler, PointerEventHandler } from 'react';

export interface SidebarResizeHandleProps {
  /** Which edge the sidebar sits on: `'start'` places the handle on its right edge; `'end'` places it on its left edge. */
  side?: 'start' | 'end';
  ariaLabel: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  className?: string;
  onPointerDown: PointerEventHandler<HTMLDivElement>;
  onPointerMove: PointerEventHandler<HTMLDivElement>;
  onPointerUp: PointerEventHandler<HTMLDivElement>;
  onPointerCancel: PointerEventHandler<HTMLDivElement>;
  onLostPointerCapture: PointerEventHandler<HTMLDivElement>;
  onDoubleClick: MouseEventHandler<HTMLDivElement>;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
}

export default function SidebarResizeHandle({
  side = 'start',
  ariaLabel,
  width,
  minWidth,
  maxWidth,
  className,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onDoubleClick,
  onKeyDown,
}: SidebarResizeHandleProps) {
  const classes = [
    'basil-sidebar-resize-handle',
    side === 'end' ? 'basil-sidebar-resize-handle--end' : 'basil-sidebar-resize-handle--start',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={classes}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
    />
  );
}
