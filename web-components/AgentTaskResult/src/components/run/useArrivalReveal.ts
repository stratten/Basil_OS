import { useLayoutEffect, useState } from 'react';

/**
 * Tells a list which of its items may be shown, so an item that arrives after the list is already on screen can open in with `CollapsiblePresence` instead of popping in at full height. `CollapsiblePresence` animates only a region that turns visible after it was first rendered, and a new row is a brand-new instance that is visible from its first render, so the list holds the new row back for one step and then reveals it.
 *
 * Every id present on the first render is revealed at once, so a list that is put on screen, such as a turn that has just been expanded, appears whole and nothing is animated. An id that arrives later is not in the returned set for the render that first sees it; the layout effect adds it before the browser paints, so the reader never sees the held-back state. An id that has been revealed stays revealed, so a row that leaves and returns does not animate twice.
 */
export function useArrivalReveal(ids: readonly string[]): ReadonlySet<string> {
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set(ids));

  useLayoutEffect(() => {
    const arrivals = ids.filter(id => !revealed.has(id));
    if (arrivals.length === 0) return;
    setRevealed(current => new Set([...current, ...arrivals]));
  });

  return revealed;
}
