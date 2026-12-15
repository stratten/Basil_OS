import type { CSSProperties, ReactNode } from 'react';
import SidebarResizeHandle from './SidebarResizeHandle';
import { useSidebarResize, type SidebarResizeOptions } from './useSidebarResize';

export interface CollapsibleSidebarResizeConfig extends Omit<SidebarResizeOptions, 'side' | 'disabled'> {
  ariaLabel?: string;
}

interface CollapsibleSidebarProps {
  expanded: boolean;
  className?: string;
  /** Per-instance values for the sidebar's width custom properties. */
  style?: CSSProperties;
  ariaLabel?: string;
  element?: 'aside' | 'div';
  /** Which window edge the sidebar sits on; an `end` sidebar anchors its layers to the right so the width transition reveals it from the right edge. */
  side?: 'start' | 'end';
  /** Enables a shared drag-to-resize handle on the sidebar's inner edge while expanded. */
  resizable?: CollapsibleSidebarResizeConfig;
  collapsedContent: ReactNode;
  children: ReactNode;
}

// Both layers stay mounted so the width transition and crossfade run in both directions; the inactive layer is inert and hidden from assistive technology.
export default function CollapsibleSidebar({
  expanded,
  className,
  style,
  ariaLabel,
  element = 'aside',
  side = 'start',
  resizable,
  collapsedContent,
  children,
}: CollapsibleSidebarProps) {
  const resize = useSidebarResize({
    side,
    defaultWidth: resizable?.defaultWidth ?? 220,
    minWidth: resizable?.minWidth ?? 160,
    maxWidth: resizable?.maxWidth ?? 480,
    maxViewportFraction: resizable?.maxViewportFraction,
    textScale: resizable?.textScale,
    storageKey: resizable?.storageKey,
    keyboardStep: resizable?.keyboardStep,
    disabled: !resizable || !expanded,
    onWidthChange: resizable?.onWidthChange,
  });

  const Root = element;
  const rootClassName = [
    'basil-collapsible-sidebar',
    side === 'end' ? 'basil-collapsible-sidebar--end' : '',
    expanded ? 'is-expanded' : 'is-collapsed',
    resizable && resize.isResizing ? 'basil-sidebar--resizing' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const mergedStyle: CSSProperties | undefined = resizable
    ? ({
        ...style,
        '--basil-sidebar-expanded-width': `${resize.width}px`,
      } as CSSProperties)
    : style;

  return (
    <Root className={rootClassName} style={mergedStyle} aria-label={ariaLabel}>
      <div
        className="basil-collapsible-sidebar__layer basil-collapsible-sidebar__layer--collapsed"
        aria-hidden={expanded}
        {...(expanded ? { inert: '' } : {})}
      >
        {collapsedContent}
      </div>
      <div
        className="basil-collapsible-sidebar__layer basil-collapsible-sidebar__layer--expanded"
        aria-hidden={!expanded}
        {...(expanded ? {} : { inert: '' })}
      >
        {children}
      </div>
      {resizable && expanded && (
        <SidebarResizeHandle
          side={side}
          ariaLabel={resizable.ariaLabel ?? `Resize ${ariaLabel ?? 'sidebar'}`}
          width={resize.width}
          minWidth={resize.minWidth}
          maxWidth={resize.maxWidth}
          {...resize.resizeHandleProps}
        />
      )}
    </Root>
  );
}
