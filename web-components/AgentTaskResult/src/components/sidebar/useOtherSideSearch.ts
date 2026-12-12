import { useCallback, useRef, useState } from 'react';
import * as api from '../../services/api';
import type { AgentTaskListItem } from '../../types';
import { filterRequestOptions } from './useSidebarFilters';
import type { SidebarFilters } from './sidebarFilters';

export type OtherSideSearchStatus = 'idle' | 'loading' | 'done' | 'error';

/**
 * The search of the list the sidebar is not showing, run only when the user asks for it at the end of a search.
 * In Tasks that list is Archived, and in Archived it is Tasks, so a search never has to be repeated by hand to make sure nothing was missed.
 * The results are kept apart from the shown list, so they can be listed under their own heading and do not disturb the list's own refresh logic.
 */
export function useOtherSideSearch() {
  const [status, setStatus] = useState<OtherSideSearchStatus>('idle');
  const [items, setItems] = useState<AgentTaskListItem[]>([]);
  // A new search, a reset, or a view change makes any response still in flight stale.
  const requestSeqRef = useRef(0);

  /** Searches the other side. `otherSideIsArchived` is true when the sidebar is showing Tasks, so the other side is Archived. The same filters apply to both sides. */
  const search = useCallback(async (query: string, otherSideIsArchived: boolean, filters: SidebarFilters, limit: number) => {
    const requestSeq = ++requestSeqRef.current;
    setStatus('loading');
    setItems([]);
    try {
      const result = await api.searchAgentTasks(query, limit, 0, { archived: otherSideIsArchived, ...filterRequestOptions(filters) });
      if (requestSeq !== requestSeqRef.current) return;
      setItems(result.agentTasks);
      setStatus('done');
    } catch (err) {
      if (requestSeq !== requestSeqRef.current) return;
      console.error('[Sidebar] Other-side search error:', err);
      setStatus('error');
    }
  }, []);

  /** Forgets the results and ignores any response still in flight. Called when the query, the filters or the view change, because the results no longer answer what is on screen. */
  const reset = useCallback(() => {
    requestSeqRef.current += 1;
    setStatus('idle');
    setItems([]);
  }, []);

  /** Drops rows that were archived, restored or deleted elsewhere, so the section does not show tasks that have since left that side. */
  const removeIds = useCallback((ids: ReadonlySet<string>) => {
    setItems(prev => (prev.some(item => ids.has(item.id)) ? prev.filter(item => !ids.has(item.id)) : prev));
  }, []);

  return { status, items, search, reset, removeIds };
}
