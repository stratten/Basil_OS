import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { WindowControlButton } from '../windowChrome/WindowControlButton';
import './anchored-popover-modal.css';

/** Theme tokens copied from the anchor element so the portal matches the host's scoped theme. */
const THEME_TOKENS = [
  '--background-primary',
  '--background-secondary',
  '--background-tertiary',
  '--text-primary',
  '--text-secondary',
  '--text-tertiary',
  '--primary',
  '--primary-hover',
  '--primary-soft',
  '--primary-text',
  '--secondary',
  '--text-on-primary',
  '--text-on-secondary',
  '--separator-color',
  '--field-border',
  '--modal-card-border-color',
  '--shadow-dark',
  '--border-thin',
  '--corner-radius-small',
  '--corner-radius-medium',
  '--corner-radius-large',
  '--font-family-light',
  '--font-family-medium',
  '--font-family-bold',
  '--font-size-body',
  '--font-size-callout',
  '--font-size-footnote',
  '--font-size-status-small',
  '--font-size-status-tiny',
  '--notice-base',
  '--notice-text',
  '--warning-base',
  '--warning-text',
  '--error-base',
  '--error-text',
  '--success-base',
  '--border-medium',
  '--padding-xs',
  '--padding-s',
  '--padding-m',
  '--padding-l',
  '--text-scale',
] as const;

const GAP = 8;
const EDGE = 8;

function readThemeTokens(source: Element | null): Record<string, string> {
  if (!source) return {};
  const computed = getComputedStyle(source);
  const tokens: Record<string, string> = {};
  for (const name of THEME_TOKENS) {
    const value = computed.getPropertyValue(name).trim();
    if (value) tokens[name] = value;
  }
  const colorScheme = computed.getPropertyValue('color-scheme').trim();
  if (colorScheme) tokens.colorScheme = colorScheme;
  return tokens;
}

export interface AnchoredPopoverModalProps {
  /** Whether the popover is currently open. */
  isOpen: boolean;
  /** Element the popover anchors near. When null or detached, the popover centers horizontally near the bottom edge. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Popover heading text. */
  title: string;
  /** Optional short line below the title. */
  subtitle?: string;
  /** Called whenever the user closes via Escape, outside click, or the close button. */
  onClose: () => void;
  /** Preferred width in px; clamped to viewport width minus margins. */
  width?: number;
  /** Preferred placement relative to the anchor; automatically flips if viewport space is tighter. */
  preferredPlacement?: 'above' | 'below';
  /** Optional footer content rendered below the scrollable body. */
  footer?: ReactNode;
  /** Optional extra class name on the popover container. */
  className?: string;
  /** Body content. */
  children: ReactNode;
}

interface PopoverPosition {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight?: number;
}

function samePosition(a: PopoverPosition, b: PopoverPosition): boolean {
  return a.left === b.left && a.top === b.top && a.bottom === b.bottom && a.maxHeight === b.maxHeight;
}

/**
 * Reusable portal-based anchored popover modal with copied host theme tokens, viewport clamping, Escape/outside-click dismissal, and focus restoration.
 */
export function AnchoredPopoverModal({
  isOpen,
  anchorRef,
  title,
  subtitle,
  onClose,
  width = 420,
  preferredPlacement = 'above',
  footer,
  className = '',
  children,
}: AnchoredPopoverModalProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();
  const [position, setPosition] = useState<PopoverPosition>({ left: EDGE, top: EDGE });
  const [theme, setTheme] = useState<Record<string, string>>({});

  function place(): void {
    const popover = popoverRef.current?.getBoundingClientRect();
    if (!popover) return;
    const anchor = anchorRef.current?.getBoundingClientRect();
    const maxLeft = Math.max(EDGE, window.innerWidth - popover.width - EDGE);
    const maxTop = Math.max(EDGE, window.innerHeight - popover.height - EDGE);

    let next: PopoverPosition;
    if (!anchor || (anchor.width === 0 && anchor.height === 0)) {
      next = {
        left: Math.max(EDGE, Math.min((window.innerWidth - popover.width) / 2, maxLeft)),
        top: Math.max(EDGE, Math.min((window.innerHeight - popover.height) / 2, maxTop)),
        maxHeight: Math.max(120, window.innerHeight - EDGE * 2),
      };
    } else {
      const spaceAbove = Math.max(0, anchor.top - GAP - EDGE);
      const spaceBelow = Math.max(0, window.innerHeight - anchor.bottom - GAP - EDGE);
      const openAbove =
        preferredPlacement === 'above'
          ? spaceAbove >= popover.height || spaceAbove >= spaceBelow
          : !(spaceBelow >= popover.height || spaceBelow >= spaceAbove);
      const left = Math.max(EDGE, Math.min(anchor.left, maxLeft));

      if (openAbove) {
        // Pin via CSS `bottom` so height animations inside the popover expand upward natively without a frame-late `top` recalculation jitter.
        next = {
          left,
          bottom: Math.max(EDGE, window.innerHeight - anchor.top + GAP),
          maxHeight: Math.max(120, spaceAbove),
        };
      } else {
        next = {
          left,
          top: Math.max(EDGE, anchor.bottom + GAP),
          maxHeight: Math.max(120, spaceBelow),
        };
      }
    }

    setPosition((prev) => (samePosition(prev, next) ? prev : next));
  }

  useLayoutEffect(() => {
    if (!isOpen) return;
    setTheme(readThemeTokens(anchorRef.current ?? document.documentElement));
    place();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, width, preferredPlacement]);

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    popoverRef.current?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      const popoverEl = popoverRef.current;
      if (!popoverEl) return;
      const target = event.target instanceof Node ? event.target : null;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (path.includes(popoverEl) || (target && popoverEl.contains(target))) return;
      if (target instanceof Element && target.closest('.tokenized-select__menu')) return;
      const anchorEl = anchorRef.current;
      if (anchorEl && (path.includes(anchorEl) || (target && anchorEl.contains(target)))) return;
      onCloseRef.current();
    };
    const reposition = () => place();
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
      previousFocusRef.current?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    }
  }

  return createPortal(
    <div
      ref={popoverRef}
      tabIndex={-1}
      className={`basil-anchored-popover${className ? ` ${className}` : ''}`}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      style={{
        position: 'fixed',
        left: position.left,
        ...(position.top !== undefined ? { top: position.top } : {}),
        ...(position.bottom !== undefined ? { bottom: position.bottom } : {}),
        ...(position.maxHeight !== undefined ? { maxHeight: `${position.maxHeight}px` } : {}),
        width: `${width}px`,
        ...theme,
      } as CSSProperties}
      onKeyDown={handleKeyDown}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <header className="basil-anchored-popover__header">
        <WindowControlButton
          kind="close"
          className="basil-anchored-popover__close"
          label={`Close ${title}`}
          onClick={() => onCloseRef.current()}
        />
        <div className="basil-anchored-popover__heading">
          <h3 className="basil-anchored-popover__title" id={titleId}>{title}</h3>
          {subtitle && <p className="basil-anchored-popover__subtitle">{subtitle}</p>}
        </div>
      </header>
      <div className="basil-anchored-popover__body">{children}</div>
      {footer && <footer className="basil-anchored-popover__footer">{footer}</footer>}
    </div>,
    document.body,
  );
}

export default AnchoredPopoverModal;
