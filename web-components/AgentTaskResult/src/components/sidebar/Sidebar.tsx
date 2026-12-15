import { useState, useRef, useCallback, type CSSProperties, type MouseEvent } from 'react';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import SidebarResizeHandle from '@shared/disclosure/SidebarResizeHandle';
import { useSidebarResize } from '@shared/disclosure/useSidebarResize';
import type {
  AgentTaskListItem,
  DisplayableAgentTask,
} from '../../types';
import { useAllAgents, useSelectAgent, agentStore } from '../../store/agentStore';
import * as api from '../../services/api';
import { openDetachedAgentTask, startNewAgentTaskCapture } from '../../services/bridge';
import { AgentTaskRow } from './AgentTaskRow';
import { SidebarContextMenu, type SidebarContextMenuState } from './SidebarContextMenu';
import CollapsedTaskDots from './CollapsedTaskDots';
import {
  AgentTaskSidebarToggleIcon,
  MicrophoneIcon,
  WarningIcon,
} from './SidebarIcons';
import { buildSidebarRows } from './buildSidebarRows';
import { isActiveStatus } from './sidebarItemBuilders';
import { usePendingFollowUps } from '../../store/pendingFollowUps';
import { loadHistoryResult } from './loadHistoryResult';
import { useSidebarArchiveActions } from './useSidebarArchiveActions';
import { useSidebarHistory } from './useSidebarHistory';
import { useSidebarRename } from './useSidebarRename';
import { clearSearchFocus, publishSearchFocus } from '@shared/search/searchFocusStore';
import { SidebarHeader, type SidebarViewMode } from './SidebarHeader';
import { hasActiveFilters } from './sidebarFilters';
import { useOtherSideSearch } from './useOtherSideSearch';
import { OtherSideSearchSection } from './OtherSideSearchSection';

const HISTORY_PAGE_SIZE = 300;
const ROW_SLIDE_LIMIT_PX = 400;
const ROW_LEAVING_COPY_LIMIT = 10;

export function isLiveAgentTaskStatus(status: string): boolean {
  return ['capturing', 'routing', 'processing', 'awaiting_user_input', 'needs_clarification', 'paused'].includes(status);
}

// --- Main Sidebar Component ---

interface Props {
  isExpanded: boolean;
  canLoadData: boolean;
  onToggle: () => void;
  onViewHistoricalAgentTask: (detail: DisplayableAgentTask) => void;
  onViewAgentTask: (agentTaskId: string) => void;
  onViewScheduledAgentTask: (scheduledAgentTaskId: string) => void;
  onCreateScheduledAgentTask: () => void;
  selectedScheduledAgentTaskId?: string | null;
  // Monotonically-increasing counter bumped by the parent whenever the set of
  // scheduled agent tasks changes outside of this component (e.g. a new schedule
  // is persisted via the create form). When this value changes we re-fetch
  // the scheduled list so the newly-created row shows up — and, combined
  // with `selectedScheduledAgentTaskId`, highlights as selected — without the
  // user having to toggle views to force a refresh.
  scheduledListVersion?: number;
  // Fired after a schedule is paused or resumed from its row, so the parent can bump `scheduledListVersion` and an open schedule view shows the new state. Without it the sidebar reloads its own list.
  onScheduledUpdated?: (scheduledAgentTaskId: string) => void;
  viewedAgentTaskId?: string | null;
  viewedRootId?: string | null;
  onAgentTaskDeleted?: (agentTaskId: string) => void;
  // Root task ids open in a detached window; their rows suppress the
  // approval/awaiting signal since the pop-out owns the interactive surface.
  detachedRootsElsewhere?: Set<string>;
}

export default function Sidebar({
  isExpanded,
  canLoadData,
  onToggle,
  onViewHistoricalAgentTask,
  onViewAgentTask,
  onViewScheduledAgentTask,
  onCreateScheduledAgentTask,
  selectedScheduledAgentTaskId,
  scheduledListVersion,
  onScheduledUpdated,
  viewedAgentTaskId,
  viewedRootId,
  onAgentTaskDeleted,
  detachedRootsElsewhere,
}: Props) {
  const allAgents = useAllAgents();
  const selectAgent = useSelectAgent();
  const selectedId = agentStore.getSelectedAgentId();

  const [viewMode, setViewMode] = useState<SidebarViewMode>('history');
  const otherSide = useOtherSideSearch();
  const listRef = useRef<HTMLDivElement>(null);
  // Only the most recent click may open a task, so a slow load for an earlier click cannot replace a later one.
  const selectRequestSeqRef = useRef(0);
  // The finished task whose content is being fetched after a click. The ref lets a repeat click on the same row be ignored without waiting for a render.
  const [openingId, setOpeningId] = useState<string | null>(null);
  const openingIdRef = useRef<string | null>(null);

  // Id of the history row currently showing its inline "Delete this
  // AgentTask?" confirmation in place of its normal content (see
  // AgentTaskRow's isPendingDelete prop). Only one row confirms at a time.
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<SidebarContextMenuState | null>(null);

  const activeIds = new Set(allAgents.map(a => a.agentTaskId));

  const {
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
  } = useSidebarHistory({
    isExpanded,
    canLoadData,
    viewMode,
    scheduledListVersion,
    activeIds,
    resetOtherSide: otherSide.reset,
  });

  const { renamingId, startRename, cancelRename, submitRename } = useSidebarRename({
    setHistory,
    setLoadedHistory,
    setContextMenu,
  });

  const handleSelectHistory = useCallback(async (item: AgentTaskListItem) => {
    if (isLiveAgentTaskStatus(item.status)) {
      // A live chain keeps following its own output, so it has no search jump, and any pending history load is superseded.
      selectRequestSeqRef.current += 1;
      openingIdRef.current = null;
      setOpeningId(null);
      clearSearchFocus();
      onViewAgentTask(item.id);
      return;
    }

    // A second click on a row that is already opening would only repeat the same request.
    if (openingIdRef.current === item.id) return;
    const requestSeq = ++selectRequestSeqRef.current;
    openingIdRef.current = item.id;
    setOpeningId(item.id);
    try {
      const { displayable, focus } = await loadHistoryResult(item.id, searchQuery);
      if (requestSeq !== selectRequestSeqRef.current) return;
      // Publish before showing the task so the result window sees the jump target on its first render of this chain.
      if (focus) publishSearchFocus(focus);
      else clearSearchFocus();
      onViewHistoricalAgentTask(displayable);
    } catch (err) {
      console.error('[Sidebar] Failed to load AgentTask detail:', err);
    } finally {
      // A newer click owns the opening state now, so only the latest request clears it.
      if (requestSeq === selectRequestSeqRef.current) {
        openingIdRef.current = null;
        setOpeningId(null);
      }
    }
  }, [onViewAgentTask, onViewHistoricalAgentTask, searchQuery]);

  const handleSelectHistoryId = useCallback((id: string) => {
    const item = history.find(historyItem => historyItem.id === id)
      ?? otherSide.items.find(historyItem => historyItem.id === id);
    if (item) void handleSelectHistory(item);
  }, [handleSelectHistory, history, otherSide.items]);

  const switchViewMode = (next: SidebarViewMode) => {
    if (next === viewMode) return;
    resetForViewChange();
    setContextMenu(null);
    cancelRename();
    setViewMode(next);
  };

  const handleNewAgent = () => {
    if (viewMode === 'scheduled') {
      onCreateScheduledAgentTask();
      return;
    }
    // A follow-up capture the reader abandoned never reaches registerNewAgent, so the parent it recorded is still waiting. The host sends no root id for a brand-new request, so that stale parent would claim this one and fold it into the abandoned chain.
    agentStore.consumePendingFollowUpParent();
    const preId = crypto.randomUUID();
    startNewAgentTaskCapture(preId);
  };

  const requestDelete = useCallback((id: string) => {
    setPendingDeleteId(id);
    setContextMenu(null);
  }, []);

  const itemForAgentId = useCallback((id: string): AgentTaskListItem | undefined => {
    const agent = agentStore.getAgent(id);
    if (agent) {
      return {
        id: agent.agentTaskId,
        original_prompt: agent.originalPrompt || '',
        title: agent.originalPrompt || undefined,
        timestamp: agent.timestamp || new Date().toISOString(),
        status: agent.status,
        result_severity: agent.resultSeverity,
        result_preview: '',
        file_count: 0,
        follow_up_count: 0,
      };
    }
    return history.find(historyItem => historyItem.id === id);
  }, [history]);

  const detachAgentTaskById = useCallback((id: string) => {
    const agent = agentStore.getAgent(id);
    openDetachedAgentTask(agent?.rootTaskId || id);
  }, []);

  const openContextMenuForId = useCallback((event: MouseEvent, id: string) => {
    event.preventDefault();
    event.stopPropagation();
    const item = itemForAgentId(id);
    if (!item) return;
    const agent = agentStore.getAgent(id);
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      item,
      rootTaskId: agent?.rootTaskId,
      canDelete: agent ? !isActiveStatus(agent.status) : true,
      canArchive: agent ? !isActiveStatus(agent.status) : !isLiveAgentTaskStatus(item.status),
    });
  }, [itemForAgentId]);

  const cancelAgentTask = useCallback(async (agentTaskId: string) => {
    agentStore.markCanceling(agentTaskId);
    try {
      await api.cancelSession(agentTaskId);
    } catch (err) {
      console.error('[Sidebar] Cancel failed:', err);
    }
  }, []);

  const cancelDelete = useCallback(() => {
    setPendingDeleteId(null);
  }, []);

  const { sessionArchivedRootIds, confirmDelete, archiveChain, unarchiveChain, moveOtherSideRow } = useSidebarArchiveActions({
    allAgents,
    viewMode,
    searchQuery,
    setHistory,
    setLoadedHistory,
    setContextMenu,
    setPendingDeleteId,
    removeOtherSideIds: otherSide.removeIds,
    loadHistory,
    rerunSearch,
    onAgentTaskDeleted,
  });

  const openOtherSideContextMenu = (event: MouseEvent, id: string) => {
    event.preventDefault();
    event.stopPropagation();
    const item = otherSide.items.find(match => match.id === id);
    if (!item) return;
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      item,
      canDelete: true,
      canArchive: !isLiveAgentTaskStatus(item.status),
      otherSide: true,
    });
  };

  const isSearchActive = searchQuery.trim().length > 0;
  const filtersActive = hasActiveFilters(filters);
  const pendingFollowUps = usePendingFollowUps();
  const isArchivedView = viewMode === 'archived';

  // The offer waits until the shown list has finished searching for this exact query, and stays out of the way while that list is loading or has failed.
  const otherSideOfferVisible = viewMode !== 'scheduled'
    && isSearchActive
    && !historyLoading
    && !historyError
    && !historyDeepSearching
    && settledQuery === searchQuery.trim();

  const confirmDeleteScheduled = useCallback((scheduledAgentTaskId: string) => {
    setPendingDeleteId(null);
    api.deleteScheduledAgentTask(scheduledAgentTaskId)
      .then(() => loadScheduled())
      .catch((err) => console.error('[Sidebar] Failed to delete scheduled agent task', err));
  }, [loadScheduled]);

  // Sets the schedule to the state its status dot asked for. Deactivating cancels its pending runs and activating re-enqueues them, the same as the Deactivate and Activate button in the schedule's own view.
  const toggleScheduled = useCallback((scheduledAgentTaskId: string, nextActive: boolean) => {
    api.updateScheduledAgentTask(scheduledAgentTaskId, { is_active: nextActive })
      .then(() => {
        if (onScheduledUpdated) onScheduledUpdated(scheduledAgentTaskId);
        else loadScheduled();
      })
      .catch((err) => console.error('[Sidebar] Failed to update scheduled agent task', err));
  }, [loadScheduled, onScheduledUpdated]);

  const { unifiedItems, otherSideRows } = buildSidebarRows({
    viewMode,
    isSearchActive,
    filters,
    filtersActive,
    filteredBackendIds,
    allAgents,
    sessionArchivedRootIds,
    history,
    otherSideItems: otherSide.items,
    scheduled,
    activeIds,
    detachedRootsElsewhere,
    selectedId,
    viewedAgentTaskId,
    viewedRootId,
    selectedScheduledAgentTaskId,
    openingId,
    pendingDeleteId,
    renamingId,
    pendingFollowUps,
    actions: {
      selectAgent,
      selectHistoryId: handleSelectHistoryId,
      requestDelete,
      confirmDelete,
      confirmDeleteScheduled,
      cancelDelete,
      archiveChain,
      unarchiveChain,
      moveOtherSideRow,
      detachAgentTask: detachAgentTaskById,
      cancelAgentTask,
      openContextMenuForId,
      openOtherSideContextMenu,
      viewScheduledAgentTask: onViewScheduledAgentTask,
      toggleScheduled,
      renameTask: submitRename,
      cancelRename,
    },
  });

  // The rows slide when a task above them is added, finished or removed, and a row that arrives or leaves fades. The limits keep a switch between the history and the scheduled list, which replaces most rows at once, from sweeping and cloning hundreds of them.
  useListReorderAnimation(listRef, unifiedItems.map(item => item.id), { maxSlidePx: ROW_SLIDE_LIMIT_PX, maxLeavingCopies: ROW_LEAVING_COPY_LIMIT });

  // The narrow strip opens from a press anywhere on it, so a reader who has just sent a follow-up can click beside it instead of traveling back to the toggle. A button on the strip keeps its own action: the toggle opens it, a dot opens that task without widening the strip. Folding it again stays with the toggle in the open list, which holds many controls a stray press must not fold away.
  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  // Renaming and the delete question both happen in the task's row, which the folded strip does not show, so choosing either from a dot's menu opens the list first. Both updates are made in one click handler, so the row appears already editing or asking.
  const openListThen = (action: (id: string) => void) => (id: string) => {
    action(id);
    if (!isExpanded) onToggle();
  };

  const openFromEmptyArea = (event: MouseEvent<HTMLDivElement>) => {
    if (isExpanded) return;
    if ((event.target as Element).closest('button')) return;
    onToggle();
  };

  const sidebarResize = useSidebarResize({
    side: 'start',
    defaultWidth: 220,
    minWidth: 170,
    maxWidth: 420,
    storageKey: 'basil.sidebar.agent-tasks.width',
    disabled: !isExpanded,
  });

  return (
    <div
      className={`sidebar ${isExpanded ? 'expanded' : 'collapsed'}${sidebarResize.isResizing ? ' basil-sidebar--resizing' : ''}`}
      data-expanded={isExpanded}
      style={isExpanded ? ({ '--sidebar-expanded-width': `${sidebarResize.width}px` } as CSSProperties) : undefined}
    >
      <div
        className="sidebar-content-layer sidebar-content-layer--collapsed"
        aria-hidden={isExpanded}
        inert={isExpanded ? '' : undefined}
        onClick={openFromEmptyArea}
      >
        <div style={{ padding: 'var(--padding-xs)' }}>
          <button className="sidebar-toggle-btn" onClick={onToggle} title="Show task history">
            <AgentTaskSidebarToggleIcon />
          </button>
        </div>
        <CollapsedTaskDots items={viewMode === 'history' ? unifiedItems : []} />
      </div>
      <div
        className="sidebar-content-layer sidebar-content-layer--expanded"
        aria-hidden={!isExpanded}
        inert={!isExpanded ? '' : undefined}
      >
      <SidebarHeader
        viewMode={viewMode}
        searchQuery={searchQuery}
        onSearchInput={handleSearchInput}
        onNewAgent={handleNewAgent}
        onSwitchView={switchViewMode}
        onFold={onToggle}
        filters={filters}
        filtersExpanded={filtersExpanded}
        onFiltersChange={updateFilters}
        onFiltersClear={clearFilters}
        onToggleFilters={toggleFiltersExpanded}
      />

      <div className="sidebar-list" style={{ flex: 1 }} ref={listRef}>
        {viewMode !== 'scheduled' && historyDeepSearching && !historyLoading && (
          <div style={{ padding: '6px 12px', fontSize: 'calc(11px * var(--text-scale, 1))', color: 'var(--text-secondary)' }}>
            Searching full history...
          </div>
        )}
        {historyLoading && (
          <div className="empty-state">
            <div className="loading-spinner" />
            <span>{viewMode === 'scheduled' ? 'Loading scheduled jobs...' : viewMode === 'archived' ? 'Loading archived tasks...' : 'Loading tasks...'}</span>
          </div>
        )}
        {historyError && (
          <div className="empty-state">
            <WarningIcon size={16} />
            <span>{historyError}</span>
            <button className="action-btn" onClick={() => loadHistory()}>Retry</button>
          </div>
        )}
        {!historyLoading && !historyError && unifiedItems.length === 0 && viewMode !== 'scheduled' && filtersActive && (
          <div className="empty-state sidebar-filtered-empty">
            <MicrophoneIcon size={24} />
            <span>No tasks match these filters</span>
            <button className="action-btn" onClick={clearFilters}>Clear filters</button>
          </div>
        )}
        {!historyLoading && !historyError && unifiedItems.length === 0 && !(viewMode !== 'scheduled' && filtersActive) && (
          <div className="empty-state">
            <MicrophoneIcon size={24} />
            <span>{viewMode === 'scheduled' ? 'No scheduled tasks' : viewMode === 'archived' ? (isSearchActive ? 'No archived tasks match' : 'No archived tasks') : (isSearchActive ? 'No tasks match' : 'No tasks yet')}</span>
          </div>
        )}
        {unifiedItems.map(item => (
          <AgentTaskRow key={item.id} {...item} />
        ))}
        {viewMode !== 'scheduled' && (
          <OtherSideSearchSection
            otherSide={isArchivedView ? 'tasks' : 'archived'}
            status={otherSide.status}
            offerVisible={otherSideOfferVisible}
            rows={otherSideRows}
            onSearch={() => void otherSide.search(searchQuery.trim(), !isArchivedView, filters, HISTORY_PAGE_SIZE)}
          />
        )}
      </div>

      </div>
      {isExpanded && (
        <SidebarResizeHandle
          side="start"
          ariaLabel="Resize task history sidebar"
          width={sidebarResize.width}
          minWidth={sidebarResize.minWidth}
          maxWidth={sidebarResize.maxWidth}
          {...sidebarResize.resizeHandleProps}
        />
      )}
      {/* The menu sits beside the two layers, not in the open list's layer, because that layer is inert and invisible while the strip is folded, and a dot's right-click menu has to work there too. */}
      {contextMenu && (
        <SidebarContextMenu
          menu={contextMenu}
          isArchivedView={isArchivedView}
          onClose={closeContextMenu}
          onRename={openListThen(startRename)}
          onArchive={(target, otherSide) => {
            if (otherSide) void moveOtherSideRow(target);
            else void (isArchivedView ? unarchiveChain(target) : archiveChain(target));
          }}
          onDelete={openListThen(requestDelete)}
        />
      )}
    </div>
  );
}
