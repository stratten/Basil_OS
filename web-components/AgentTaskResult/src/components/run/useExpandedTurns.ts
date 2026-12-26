import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChainExpansionMode } from '../../app/display/chainExpansionPreference';
import {
  collapseAllEarlierTurns,
  expandAllEarlierTurns,
  keepVisibleTurnsOpen,
  pruneTurnOverrides,
  resolveExpandedTurns,
  revealEarlierTurn,
  toggleEarlierTurn,
  trimTurnOverridesForMode,
  type TurnOverride,
} from './expandedTurns';

/** Which earlier turns of a chain are open: the newest ones by default, then whatever the reader has opened or closed, honoring the single or multiple expansion setting. */
export function useExpandedTurns(
  mode: ChainExpansionMode,
  priorRunIds: readonly string[],
  getFirstVisibleRunId: () => string | null = () => null,
) {
  const [overrides, setOverrides] = useState<TurnOverride[]>([]);
  // When the chain grows, the turns the reader can see stay open. This has to be decided while rendering, before the page changes, so the viewport is read as the reader last saw it.
  const [trackedRunIds, setTrackedRunIds] = useState(priorRunIds);
  if (trackedRunIds !== priorRunIds) {
    setTrackedRunIds(priorRunIds);
    const kept = keepVisibleTurnsOpen(overrides, trackedRunIds, priorRunIds, getFirstVisibleRunId);
    if (kept !== overrides) setOverrides([...kept]);
  }
  const expandedIds = useMemo(
    () => resolveExpandedTurns(pruneTurnOverrides(overrides, priorRunIds), priorRunIds),
    [overrides, priorRunIds],
  );
  // The handlers below are handed to memoized earlier turns, so they keep one identity and read the chain through a ref.
  const priorRunIdsRef = useRef(priorRunIds);
  priorRunIdsRef.current = priorRunIds;

  // Switching from multiple to single keeps only the older turn that was opened most recently.
  useEffect(() => {
    setOverrides(current => {
      const trimmed = trimTurnOverridesForMode(current, mode, priorRunIdsRef.current);
      return trimmed.length === current.length ? current : trimmed;
    });
  }, [mode]);

  const toggleTurn = useCallback(
    (runId: string) => setOverrides(current => toggleEarlierTurn(current, mode, priorRunIdsRef.current, runId)),
    [mode],
  );
  const revealRun = useCallback(
    (runId: string, isPriorRun: boolean) =>
      setOverrides(current => revealEarlierTurn(current, mode, priorRunIdsRef.current, runId, isPriorRun)),
    [mode],
  );
  const expandAll = useCallback(() => setOverrides(expandAllEarlierTurns(priorRunIdsRef.current)), []);
  const collapseAll = useCallback(() => setOverrides(collapseAllEarlierTurns(priorRunIdsRef.current)), []);

  return { expandedIds, toggleTurn, revealRun, expandAll, collapseAll };
}
