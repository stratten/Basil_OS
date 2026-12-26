import { useCallback, useMemo, useState } from 'react';
import type { GraphViewNode } from '../pensieveApi';
import type { ConstellationTriageItem } from '../constellation/ConstellationTriagePanel';
import { buildTriageList, triageCounts, type TriageScope } from '../constellation/constellationTriage';

export interface TriageState {
  items: ConstellationTriageItem[];
  index: number;
  scope: TriageScope;
}

/** Stepping through the items that wait on the user, one at a time. The list is a snapshot taken when triage starts, so answering an item does not remove it from under the user's feet. */
export function useTriageSession(nodes: readonly GraphViewNode[], onFocusItem: (item: ConstellationTriageItem) => void) {
  const [triage, setTriage] = useState<TriageState | null>(null);
  const counts = useMemo(() => triageCounts(nodes), [nodes]);

  const start = useCallback(
    (scope: TriageScope) => {
      const items: ConstellationTriageItem[] = buildTriageList(nodes, scope);
      if (items.length === 0) return;
      setTriage({ items, index: 0, scope });
      onFocusItem(items[0]);
    },
    [nodes, onFocusItem],
  );

  const step = useCallback(
    (delta: number) => {
      if (!triage) return;
      const next = triage.index + delta;
      if (next < 0 || next >= triage.items.length) return;
      setTriage({ ...triage, index: next });
      onFocusItem(triage.items[next]);
    },
    [triage, onFocusItem],
  );

  const end = useCallback(() => setTriage(null), []);

  return { triage, counts, start, step, end };
}
