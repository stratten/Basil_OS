import { useEffect, useRef, type RefObject } from 'react';
import { hasPrimaryModifier } from '../input/platformShortcuts';

/** One searchable region of a page. `open` shows its find bar. */
export interface FindScope {
  containerRef: RefObject<HTMLElement | null>;
  /** When several scopes are available and none holds the focus, the highest priority opens. */
  priority: number;
  open: () => void;
}

const scopes = new Set<FindScope>();
let listening = false;
let lastPointerTarget: Element | null = null;

export function isFindShortcut(event: KeyboardEvent, platformOverride?: string): boolean {
  return hasPrimaryModifier(event, platformOverride) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
}

function isAvailable(scope: FindScope): boolean {
  const container = scope.containerRef.current;
  return Boolean(container && container.isConnected && !container.closest('[hidden], [inert]'));
}

/** The scope whose region holds the focus (or, when the focus is on the page body, the last place the pointer went down), else the highest-priority available scope. */
export function resolveFindScope(): FindScope | null {
  const available = Array.from(scopes).filter(isAvailable);
  if (available.length === 0) return null;
  const active = document.activeElement;
  const anchor = active && active !== document.body ? active : lastPointerTarget;
  const holding = anchor ? available.filter(scope => scope.containerRef.current?.contains(anchor)) : [];
  const pool = holding.length > 0 ? holding : available;
  return pool.reduce((best, scope) => (scope.priority > best.priority ? scope : best));
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || !isFindShortcut(event)) return;
  const scope = resolveFindScope();
  if (!scope) return;
  event.preventDefault();
  scope.open();
}

function handlePointerDown(event: PointerEvent): void {
  lastPointerTarget = event.target instanceof Element ? event.target : null;
}

function startListening(): void {
  if (listening) return;
  listening = true;
  document.addEventListener('keydown', handleKeyDown);
  document.addEventListener('pointerdown', handlePointerDown, true);
}

function stopListening(): void {
  if (!listening) return;
  listening = false;
  lastPointerTarget = null;
  document.removeEventListener('keydown', handleKeyDown);
  document.removeEventListener('pointerdown', handlePointerDown, true);
}

export function registerFindScope(scope: FindScope): () => void {
  scopes.add(scope);
  startListening();
  return () => {
    scopes.delete(scope);
    if (scopes.size === 0) stopListening();
  };
}

/** Makes Command-F open this surface's find bar while `enabled` and the surface is the one holding the focus (or the highest-priority one on the page). */
export function useFindScope({ containerRef, priority = 0, enabled, open }: {
  containerRef: RefObject<HTMLElement | null>;
  priority?: number;
  enabled: boolean;
  open: () => void;
}): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!enabled) return undefined;
    return registerFindScope({ containerRef, priority, open: () => openRef.current() });
  }, [containerRef, priority, enabled]);
}
