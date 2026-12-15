import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const RESIZE_ACTIVATION_DISTANCE_PX = 4;
const DEFAULT_KEYBOARD_STEP_PX = 24;
const DEFAULT_MAX_VIEWPORT_FRACTION = 0.45;

export interface SidebarResizeOptions {
  /** Which edge the sidebar sits on: `'start'` (left) widens when dragging right; `'end'` (right) widens when dragging left. */
  side?: 'start' | 'end';
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  /** Caps the sidebar width to this fraction of `window.innerWidth` (never below `minWidth`). */
  maxViewportFraction?: number;
  /** Optional text-scale multiplier applied to `defaultWidth` and `minWidth` so enlarged text stays readable without clipping. */
  textScale?: number;
  /** Optional `localStorage` key used to persist user-dragged widths across sessions. */
  storageKey?: string;
  keyboardStep?: number;
  disabled?: boolean;
  onWidthChange?: (width: number) => void;
}

interface ResizeSession {
  pointerId: number;
  startX: number;
  startWidth: number;
  isActive: boolean;
}

function readStoredWidth(storageKey?: string): number | null {
  if (!storageKey) return null;
  try {
    const raw = window.localStorage?.getItem(storageKey);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredWidth(storageKey: string | undefined, width: number | null): void {
  if (!storageKey) return;
  try {
    if (width === null) {
      window.localStorage?.removeItem(storageKey);
    } else {
      window.localStorage?.setItem(storageKey, String(Math.round(width)));
    }
  } catch {
    // Ignore storage errors in restricted WebKit or test environments.
  }
}

function computeEffectiveMaxWidth(minWidth: number, maxWidth: number, maxViewportFraction: number): number {
  const viewportWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
    ? window.innerWidth
    : maxWidth / Math.max(maxViewportFraction, 0.1);
  const viewportCap = Math.floor(viewportWidth * maxViewportFraction);
  return Math.max(minWidth, Math.min(maxWidth, viewportCap));
}

function clampWidth(width: number, minWidth: number, maxWidth: number): number {
  return Math.min(Math.max(Math.round(width), minWidth), maxWidth);
}

export function useSidebarResize({
  side = 'start',
  defaultWidth,
  minWidth,
  maxWidth,
  maxViewportFraction = DEFAULT_MAX_VIEWPORT_FRACTION,
  textScale = 1,
  storageKey,
  keyboardStep = DEFAULT_KEYBOARD_STEP_PX,
  disabled = false,
  onWidthChange,
}: SidebarResizeOptions) {
  const safeScale = Number.isFinite(textScale) && textScale > 0 ? textScale : 1;
  const scaledMinWidth = Math.round(minWidth * safeScale);
  const scaledDefaultWidth = Math.round(defaultWidth * safeScale);
  const scaledMaxWidth = Math.max(scaledMinWidth, Math.round(maxWidth * Math.max(1, safeScale)));

  const [effectiveMaxWidth, setEffectiveMaxWidth] = useState(() =>
    computeEffectiveMaxWidth(scaledMinWidth, scaledMaxWidth, maxViewportFraction)
  );
  const [userWidth, setUserWidth] = useState<number | null>(() => readStoredWidth(storageKey));
  const [isResizing, setIsResizing] = useState(false);
  const resizeSession = useRef<ResizeSession>();
  const onWidthChangeRef = useRef(onWidthChange);
  onWidthChangeRef.current = onWidthChange;

  useEffect(() => {
    const updateMaxWidth = () => {
      setEffectiveMaxWidth(computeEffectiveMaxWidth(scaledMinWidth, scaledMaxWidth, maxViewportFraction));
    };
    updateMaxWidth();
    window.addEventListener('resize', updateMaxWidth);
    return () => window.removeEventListener('resize', updateMaxWidth);
  }, [maxViewportFraction, scaledMaxWidth, scaledMinWidth]);

  const width = clampWidth(userWidth ?? scaledDefaultWidth, scaledMinWidth, effectiveMaxWidth);

  useEffect(() => {
    onWidthChangeRef.current?.(width);
  }, [width]);

  const commitWidth = useCallback((nextWidth: number) => {
    const clamped = clampWidth(nextWidth, scaledMinWidth, effectiveMaxWidth);
    setUserWidth(clamped);
    writeStoredWidth(storageKey, clamped);
  }, [effectiveMaxWidth, scaledMinWidth, storageKey]);

  const resetWidth = useCallback(() => {
    setUserWidth(null);
    writeStoredWidth(storageKey, null);
  }, [storageKey]);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    resizeSession.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
      isActive: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [disabled, width]);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const session = resizeSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - session.startX;
    if (!session.isActive) {
      if (Math.abs(deltaX) < RESIZE_ACTIVATION_DISTANCE_PX) return;
      session.isActive = true;
      setIsResizing(true);
    }
    event.preventDefault();
    const nextWidth = side === 'start' ? session.startWidth + deltaX : session.startWidth - deltaX;
    commitWidth(nextWidth);
  }, [commitWidth, side]);

  const finishResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const session = resizeSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    resizeSession.current = undefined;
    if (session.isActive) setIsResizing(false);
  }, []);

  const handleDoubleClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    resetWidth();
  }, [disabled, resetWidth]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const widenKey = side === 'start' ? 'ArrowRight' : 'ArrowLeft';
    const narrowKey = side === 'start' ? 'ArrowLeft' : 'ArrowRight';
    if (event.key === widenKey) {
      event.preventDefault();
      commitWidth(width + keyboardStep);
    } else if (event.key === narrowKey) {
      event.preventDefault();
      commitWidth(width - keyboardStep);
    } else if (event.key === 'Home') {
      event.preventDefault();
      commitWidth(scaledMinWidth);
    } else if (event.key === 'End') {
      event.preventDefault();
      commitWidth(effectiveMaxWidth);
    } else if (event.key === '0' || event.key === 'Enter') {
      event.preventDefault();
      resetWidth();
    }
  }, [commitWidth, disabled, effectiveMaxWidth, keyboardStep, resetWidth, scaledMinWidth, side, width]);

  const resizeHandleProps = useMemo(() => ({
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: finishResize,
    onPointerCancel: finishResize,
    onLostPointerCapture: finishResize,
    onDoubleClick: handleDoubleClick,
    onKeyDown: handleKeyDown,
  }), [finishResize, handleDoubleClick, handleKeyDown, handlePointerDown, handlePointerMove]);

  return {
    width,
    minWidth: scaledMinWidth,
    maxWidth: effectiveMaxWidth,
    isResizing,
    resetWidth,
    resizeHandleProps,
  };
}
