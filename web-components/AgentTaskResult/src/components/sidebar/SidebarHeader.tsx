import { SidebarFilterButton, SidebarFilterPanel } from './SidebarFilterControls';
import type { SidebarFilters } from './sidebarFilters';
import { AgentTaskSidebarToggleIcon, ArchiveBoxIcon, CalendarIcon, PlusCircleIcon } from './SidebarIcons';

export type SidebarViewMode = 'history' | 'scheduled' | 'archived';

/** What the search box asks for in each list. */
function searchPlaceholder(viewMode: SidebarViewMode): string {
  if (viewMode === 'history') return 'Search tasks...';
  return viewMode === 'archived' ? 'Search archived...' : 'Search scheduled...';
}

/**
 * The top of the open task list: the list's title with its buttons (new task, the Scheduled and Archived toggles, fold), the search box with the filter button, and the filter panel. The Scheduled and Archived toggles read as pressed while their list is shown, and the filters are only offered for lists of tasks.
 */
export function SidebarHeader({
  viewMode,
  searchQuery,
  onSearchInput,
  onNewAgent,
  onSwitchView,
  onFold,
  filters,
  filtersExpanded,
  onFiltersChange,
  onFiltersClear,
  onToggleFilters,
}: {
  viewMode: SidebarViewMode;
  searchQuery: string;
  onSearchInput: (value: string) => void;
  onNewAgent: () => void;
  onSwitchView: (next: SidebarViewMode) => void;
  onFold: () => void;
  filters: SidebarFilters;
  filtersExpanded: boolean;
  onFiltersChange: (change: Partial<SidebarFilters>) => void;
  onFiltersClear: () => void;
  onToggleFilters: () => void;
}) {
  return (
    <>
      <div className="sidebar-header">
        <span className="sidebar-header-title">
          {viewMode === 'history' ? 'Tasks' : viewMode === 'scheduled' ? 'Scheduled' : 'Archived'}
        </span>
        <div style={{ display: 'flex', gap: 'var(--padding-xs)' }}>
          <button className="sidebar-toggle-btn" onClick={onNewAgent} title="Start new agent">
            {viewMode !== 'scheduled' ? <PlusCircleIcon /> : <span style={{ fontSize: 'calc(14px * var(--text-scale, 1))', lineHeight: 1 }}>+</span>}
          </button>
          <button
            className="sidebar-toggle-btn"
            onClick={() => onSwitchView(viewMode === 'scheduled' ? 'history' : 'scheduled')}
            title={viewMode === 'scheduled' ? 'View task history' : 'View scheduled tasks'}
            aria-pressed={viewMode === 'scheduled'}
          >
            <CalendarIcon />
          </button>
          <button
            className="sidebar-toggle-btn"
            onClick={() => onSwitchView(viewMode === 'archived' ? 'history' : 'archived')}
            title={viewMode === 'archived' ? 'Back to tasks' : 'Archived'}
            aria-label={viewMode === 'archived' ? 'Back to tasks' : 'Archived'}
            aria-pressed={viewMode === 'archived'}
          >
            <ArchiveBoxIcon />
          </button>
          <button className="sidebar-toggle-btn" onClick={onFold} title="Hide task history">
            <AgentTaskSidebarToggleIcon />
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <input
          className="sidebar-search-input"
          type="text"
          placeholder={searchPlaceholder(viewMode)}
          value={searchQuery}
          onChange={e => onSearchInput(e.target.value)}
        />
        {viewMode !== 'scheduled' && (
          <SidebarFilterButton
            filters={filters}
            expanded={filtersExpanded}
            onToggle={onToggleFilters}
          />
        )}
      </div>
      {viewMode !== 'scheduled' && (
        <SidebarFilterPanel
          filters={filters}
          expanded={filtersExpanded}
          onChange={onFiltersChange}
          onClear={onFiltersClear}
        />
      )}
    </>
  );
}
