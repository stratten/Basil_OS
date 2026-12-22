import { useCallback, useEffect, useState } from 'react';
import {
  cancelHistoricalGraphRelink,
  fetchHistoricalGraphRelinkProgress,
  startHistoricalGraphRelink,
} from '@shared/graph/entityGraphApi';
import type { HistoricalRelinkProgress } from '@shared/graph/types';

const RELINK_POLL_MS = 1800;

/** Starts, cancels, and polls the historical link backfill, refreshing the view when links appear or the run ends. */
export function useHistoricalRelink(refreshSilently: () => void) {
  const [relinkProgress, setRelinkProgress] = useState<HistoricalRelinkProgress | null>(null);

  useEffect(() => {
    if (!relinkProgress?.active) return undefined;
    const timer = setInterval(() => {
      void fetchHistoricalGraphRelinkProgress()
        .then((prog) => {
          setRelinkProgress(prog);
          if (!prog.active) refreshSilently();
        })
        .catch(() => {});
    }, RELINK_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshSilently, relinkProgress?.active]);

  const startBackfillLinks = useCallback(async () => {
    try {
      const resp = await startHistoricalGraphRelink(100);
      setRelinkProgress(resp.progress);
      // Deterministic backfill runs synchronously before the LLM pass starts, so refresh immediately to surface contacts, conversations, and reconciled anchors.
      refreshSilently();
    } catch {
      // ignore transient error
    }
  }, [refreshSilently]);

  const cancelBackfillLinks = useCallback(async () => {
    try {
      const resp = await cancelHistoricalGraphRelink();
      setRelinkProgress(resp.progress);
    } catch {
      // ignore transient error
    }
  }, []);

  return { relinkProgress, startBackfillLinks, cancelBackfillLinks };
}
