import { useCallback, useEffect, useRef, useState } from 'react';
import { clearSearchFocus } from '@shared/search/searchFocusStore';
import * as api from '../../services/api';
import type { AgentTaskListItem, ScheduledAgentTask } from '../../types';
import { hasActiveFilters, type SidebarFilters } from './sidebarFilters';
import type { SidebarViewMode } from './SidebarHeader';
import { filterRequestOptions, useSidebarFilters } from './useSidebarFilters';

const HISTORY_PAGE_SIZE = 300;
/** How long the search box waits after a keystroke before it asks the backend, so typing does not send a search per letter. */
const HISTORY_SEARCH_DEBOUNCE_MS = 300;

interface Args {
  isExpanded: boolean;
  canLoadData: boolean;
  viewMode: SidebarViewMode;
  /** A counter the parent bumps when the scheduled tasks change outside the sidebar, so the scheduled list reloads. */
  scheduledListVersion?: number;
  /** Ids of the live agents in the store, which the Tasks list leaves out of the backend's results because it shows them itself. */
  activeIds: Set<string>;
  /** Drops the other list's search matches, which a new query, new filters, or a new view makes stale. */
  resetOtherSide: () => void;
}

/**
 * What the open task list shows and how it gets it: the Tasks, Archived, and Scheduled lists loaded from the backend, the search box with its debounced full-history search, and the filters. Every load and search carries a sequence number, so an answer that arrives after a newer request, or after a view change, is dropped instead of repopulating the list.
 * `settledQuery` is the query whose search last finished, which the offer to search the other list waits for.
 */
export function useSidebarHistory({ isExpanded, canLoadData, viewMode, scheduledListVersion, activeIds, resetOtherSide }: Args) {
  const [history, setHistory] = useState<AgentTaskListItem[]>([]);
  const [loadedHistory, setLoadedHistory] = useState<AgentTaskListItem[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledAgentTask[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyDeepSearching, setHistoryDeepSearching] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // The query whose search of the shown list last finished. The offer to search the other list waits for it, so it does not appear in the moment between typing and the search starting.
  const [settledQuery, setSettledQuery] = useState('');
  // A filter change re-runs whichever fetch is on screen: the search when there is a query, otherwise the plain list.
  const {
    filters,
    filtersExpanded,
    filteredBackendIds,
    setFilteredBackendIds,
    updateFilters,
    clearFilters,
    toggleFiltersExpanded,
    resetForViewSwitch,
  } = useSidebarFilters({
    refreshEnabled: isExpanded && canLoadData && viewMode !== 'scheduled',
    onRefresh: refreshedFilters => {
      // The other list's matches were found with the old filters, so they no longer answer what is on screen.
      resetOtherSide();
      setSettledQuery('');
      const trimmed = searchQuery.trim();
      if (trimmed) {
        const requestSeq = ++historyRequestSeqRef.current;
        runDeepSearch(trimmed, requestSeq, refreshedFilters, 0);
      } else {
        void loadHistory();
      }
    },
  });
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyRequestSeqRef = useRef(0);

  const loadHistory = useCallback(async () => {
    if (!canLoadData || !api.isApiReady()) return;

    const requestSeq = ++historyRequestSeqRef.current;
    const isArchivedView = viewMode === 'archived';
    // The Archived view lists only backend results; live store agents never merge into it.
    const filterVisibleHistory = (agentTasks: AgentTaskListItem[]) =>
      isArchivedView ? agentTasks : agentTasks.filter(c => !activeIds.has(c.id));

    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const result = await api.listAgentTasks(HISTORY_PAGE_SIZE, 0, undefined, {
        archived: isArchivedView,
        ...filterRequestOptions(filters),
      });
      if (requestSeq !== historyRequestSeqRef.current) return;

      setFilteredBackendIds(new Set(result.agentTasks.map(item => item.id)));
      const visibleAgentTasks = filterVisibleHistory(result.agentTasks);
      setLoadedHistory(visibleAgentTasks);
      setHistory(visibleAgentTasks);
    } catch (err) {
      if (requestSeq !== historyRequestSeqRef.current) return;
      setHistoryError('Failed to load history');
      console.error('[Sidebar] History load error:', err);
    } finally {
      if (requestSeq === historyRequestSeqRef.current) {
        setHistoryLoading(false);
      }
    }
  }, [activeIds, canLoadData, filters, viewMode]);

  const loadScheduled = useCallback(async () => {
    if (!canLoadData || !api.isApiReady()) return;

    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const result = await api.listScheduledAgentTasks(true);
      setScheduled(result.agent_tasks);
    } catch (err) {
      setHistoryError('Failed to load scheduled tasks');
      console.error('[Sidebar] Scheduled load error:', err);
    } finally {
      setHistoryLoading(false);
    }
  }, [canLoadData]);

  const wasExpandedRef = useRef(isExpanded);
  useEffect(() => {
    // Folding the sidebar keeps the list it already loaded, which is what the dots in the folded strip are drawn from, so it is not fetched again.
    const justFolded = wasExpandedRef.current && !isExpanded;
    wasExpandedRef.current = isExpanded;
    if (justFolded) return;
    // The task list also loads while the sidebar starts folded, because those dots show the tasks that had activity in the last day, finished ones included.
    if (!isExpanded && viewMode !== 'history') return;
    if (!canLoadData) return;
    if (viewMode === 'scheduled') {
      loadScheduled();
    } else {
      loadHistory();
    }
  }, [isExpanded, viewMode, canLoadData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh the scheduled list whenever the parent signals that it changed
  // (e.g. a schedule was just created). We refresh regardless of current
  // view mode so the list is already warm if/when the user toggles to it;
  // when the user is already on the scheduled view, this makes the newly-
  // created row appear — and select — immediately without a view toggle.
  // Guarded on `scheduledListVersion` being defined so the initial mount
  // doesn't double-fetch alongside the view-mode effect above.
  useEffect(() => {
    if (!isExpanded) return;
    if (!canLoadData) return;
    if (scheduledListVersion === undefined) return;
    loadScheduled();
  }, [scheduledListVersion, isExpanded, canLoadData]); // eslint-disable-line react-hooks/exhaustive-deps

  const locallyFilterHistory = (items: AgentTaskListItem[], value: string) => {
    const lowered = value.trim().toLowerCase();
    if (!lowered) return items;
    return items.filter(item => {
      const haystack = [
        item.title,
        item.original_prompt,
        item.result_preview,
        item.app_name,
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(lowered);
    });
  };

  const runDeepSearch = (trimmed: string, requestSeq: number, activeFilters: SidebarFilters, delayMs: number) => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      setHistoryDeepSearching(true);
      const isArchivedView = viewMode === 'archived';
      api.searchAgentTasks(trimmed, HISTORY_PAGE_SIZE, 0, { archived: isArchivedView, ...filterRequestOptions(activeFilters) })
        .then(result => {
          if (requestSeq !== historyRequestSeqRef.current) return;
          setFilteredBackendIds(new Set(result.agentTasks.map(item => item.id)));
          setHistory(isArchivedView ? result.agentTasks : result.agentTasks.filter(c => !activeIds.has(c.id)));
        })
        .catch(err => {
          if (requestSeq === historyRequestSeqRef.current) {
            console.error('[Sidebar] Deep history search error:', err);
          }
        })
        .finally(() => {
          if (requestSeq === historyRequestSeqRef.current) {
            setHistoryDeepSearching(false);
            setSettledQuery(trimmed);
          }
        });
    }, delayMs);
  };

  const handleSearch = (value: string) => {
    const trimmed = value.trim();
    const requestSeq = ++historyRequestSeqRef.current;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    // A new query makes the other list's matches stale, and its offer waits for this query's search to finish.
    resetOtherSide();
    setSettledQuery('');
    // Active filters already narrowed the loaded rows on the backend, so only an unfiltered list can be pre-filtered locally by the query alone.
    if (!hasActiveFilters(filters)) setHistory(locallyFilterHistory(loadedHistory, value));

    if (!trimmed) {
      clearSearchFocus();
      setHistoryDeepSearching(false);
      return;
    }

    runDeepSearch(trimmed, requestSeq, filters, HISTORY_SEARCH_DEBOUNCE_MS);
  };

  // Typing in the search box: a list of tasks searches the backend as the reader types, and the scheduled list narrows in place.
  const handleSearchInput = (value: string) => {
    setSearchQuery(value);
    if (viewMode !== 'scheduled') {
      handleSearch(value);
      return;
    }
    const lowered = value.toLowerCase();
    if (!lowered) {
      loadScheduled();
      return;
    }
    setScheduled(prev => prev.filter(s => s.title.toLowerCase().includes(lowered) || s.agent_task_text.toLowerCase().includes(lowered)));
  };

  /** Runs the current search again right away, so a chain that moved between lists appears among the shown rows. */
  const rerunSearch = (trimmedQuery: string) => runDeepSearch(trimmedQuery, ++historyRequestSeqRef.current, filters, 0);

  /** Clears everything tied to the list that was shown, because the view is changing and the new one reloads itself. Filters belong to one list, so the other view starts unfiltered. */
  const resetForViewChange = () => {
    // Invalidate any in-flight list or search so a slow response cannot repopulate the previous view.
    historyRequestSeqRef.current += 1;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    resetForViewSwitch();
    resetOtherSide();
    setSettledQuery('');
    setSearchQuery('');
    setHistoryDeepSearching(false);
    setHistoryError(null);
    setHistory([]);
    setLoadedHistory([]);
  };

  return {
    history,
    setHistory,
    setLoadedHistory,
    scheduled,
    historyLoading,
    historyDeepSearching,
    historyError,
    searchQuery,
    settledQuery,
    filters,
    filtersExpanded,
    filteredBackendIds,
    updateFilters,
    clearFilters,
    toggleFiltersExpanded,
    loadHistory,
    loadScheduled,
    handleSearchInput,
    rerunSearch,
    resetForViewChange,
  };
}
