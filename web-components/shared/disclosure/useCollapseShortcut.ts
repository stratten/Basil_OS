import { useEffect, useRef } from 'react';
import { hasPrimaryModifier } from '../input/platformShortcuts';

export function isCollapseShortcut(event: KeyboardEvent, platformOverride?: string): boolean {
  return (
    hasPrimaryModifier(event, platformOverride) &&
    !event.altKey &&
    !event.shiftKey &&
    !event.repeat &&
    !event.isComposing &&
    event.key.toLowerCase() === 'e'
  );
}

export function useCollapseShortcut(toggle: () => void, enabled = true): void {
  const toggleRef = useRef(toggle);
  useEffect(() => {
    toggleRef.current = toggle;
  });

  useEffect(() => {
    if (!enabled) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isCollapseShortcut(event)) return;
      event.preventDefault();
      toggleRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
