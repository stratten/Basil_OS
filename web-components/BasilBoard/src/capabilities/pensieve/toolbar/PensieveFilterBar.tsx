import type { GraphViewResult, SortableField } from '../pensieveApi';
import type { SortDirection } from '../viewExtras';
import type { TypeVisibilityMenuProps } from '../useTypeVisibility';
import PensieveSortControl from './PensieveSortControl';
import PensieveTypesMenu from './PensieveTypesMenu';
import ToggleChip from '../controls/ToggleChip';
import { formatGroupLabel } from '../pensieveFormat';
import { EntityTypeSwatch } from '../constellation/ConstellationHeaderParts';
import '../list/pensieve-list-parity.css';

export interface FocusedEntityFilter {
  id: string;
  displayName: string;
  entityType: string;
}

interface PensieveFilterBarProps {
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  onClearSearch: () => void;
  availableEntityTypes: string[];
  activeEntityType: string | null;
  onShowAllTypes: () => void;
  onToggleEntityType: (entityType: string) => void;
  result: GraphViewResult | null;
  loading: boolean;
  hydrating: boolean;
  /** Name of the solar system whose own neighborhood is shown, or null when the global result is shown. */
  focusScopeName: string | null;
  /** True while the focused neighborhood is being fetched for the first time. */
  focusLoading: boolean;
  focusError: string | null;
  includeArchivedTasks: boolean;
  onToggleArchived: () => void;
  /** Leaves out done, canceled, and archived items, keeping people, topics, and anything else with no state. */
  hideFinished: boolean;
  onToggleHideFinished: () => void;
  /** How many filters and highlights the user has on. Shown on the Filters button, which appears only when `onOpenFilters` is given. */
  activeFilterCount?: number;
  onOpenFilters?: () => void;
  /** Fields the items in view can be ordered by. The sort control appears only when this is given with at least one entry. */
  sortableFields?: readonly SortableField[];
  sortBy?: string | null;
  sortDir?: SortDirection;
  onSortChange?: (sortBy: string | null, sortDir: SortDirection) => void;
  /** The view's own entity types and the user's replacement list, for the Types menu. The menu appears only when `onTypesChange` is given. */
  viewTypes?: string[];
  typeOverride?: string[] | null;
  onTypesChange?: (types: string[] | null) => void;
  /** The kinds drawn only as context, and which of them are switched off, for the Types menu's second group. */
  typeVisibility?: TypeVisibilityMenuProps;
  focusEntity: FocusedEntityFilter | null;
  onClearFocus: () => void;
}

export default function PensieveFilterBar({
  searchInput,
  onSearchInputChange,
  onClearSearch,
  availableEntityTypes,
  activeEntityType,
  onShowAllTypes,
  onToggleEntityType,
  result,
  loading,
  hydrating,
  focusScopeName,
  focusLoading,
  focusError,
  includeArchivedTasks,
  onToggleArchived,
  hideFinished,
  onToggleHideFinished,
  activeFilterCount = 0,
  onOpenFilters,
  sortableFields,
  sortBy = null,
  sortDir = 'desc',
  onSortChange,
  viewTypes,
  typeOverride = null,
  onTypesChange,
  typeVisibility,
  focusEntity,
  onClearFocus,
}: PensieveFilterBarProps) {
  const loadedCount = result?.stats.node_count ?? 0;
  const totalMatching = result?.stats.total_matching_count;
  const countLabel = totalMatching && totalMatching > loadedCount
    ? `${loadedCount} of ${totalMatching}`
    : `${loadedCount}`;
  const itemsLabel = !result
    ? ''
    : focusScopeName
      ? `Focused on ${focusScopeName}: ${countLabel} ${loadedCount === 1 && !(totalMatching && totalMatching > 1) ? 'item' : 'items'}`
      : `Items: ${countLabel}`;
  const waitingLoaded = result?.stats.waiting_on_user_count ?? 0;
  const waitingTotal = result?.stats.waiting_on_user_total ?? waitingLoaded;
  const waitingLabel = waitingTotal > waitingLoaded
    ? `Waiting on you: ${waitingLoaded} of ${waitingTotal}`
    : `Waiting on you: ${waitingTotal}`;
  const hiddenArchivedCount = result?.stats.hidden_archived_count ?? 0;

  return (
    <div className="pensieve-filter-bar" role="search" aria-label="Filter Pensieve">
      <div className="pensieve-search-wrap">
        <input
          type="search"
          className="pensieve-search-input"
          aria-label="Search Pensieve"
          placeholder="Search tasks, checklists, to-dos, meetings..."
          value={searchInput}
          onChange={(event) => onSearchInputChange(event.target.value)}
        />
        {searchInput && (
          <button
            type="button"
            className="pensieve-search-clear"
            aria-label="Clear search"
            onClick={onClearSearch}
          >
            ×
          </button>
        )}
      </div>
      {availableEntityTypes.length > 1 && (
        <div className="pensieve-type-filters" role="group" aria-label="Filter by item type">
          <ToggleChip pressed={!activeEntityType} onClick={onShowAllTypes}>
            All types
          </ToggleChip>
          {availableEntityTypes.map((entityType) => (
            <ToggleChip key={entityType} pressed={activeEntityType === entityType} onClick={() => onToggleEntityType(entityType)}>
              <EntityTypeSwatch entityType={entityType} />
              {formatGroupLabel(entityType, entityType)}
            </ToggleChip>
          ))}
        </div>
      )}

      {onTypesChange && (
        <PensieveTypesMenu selected={typeOverride} viewTypes={viewTypes ?? availableEntityTypes} onChange={onTypesChange} visibility={typeVisibility} />
      )}

      {onSortChange && (
        <PensieveSortControl fields={sortableFields} sortBy={sortBy} sortDir={sortDir} onChange={onSortChange} />
      )}

      {onOpenFilters && (
        <button
          type="button"
          className={`pensieve-btn pensieve-btn--subtle${activeFilterCount > 0 ? ' pensieve-btn--active' : ''}`}
          aria-haspopup="dialog"
          title="Choose what this view shows and which items get a ring or a color"
          onClick={onOpenFilters}
        >
          {activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters'}
        </button>
      )}

      <button
        type="button"
        className={`pensieve-btn pensieve-btn--subtle${hideFinished ? '' : ' pensieve-btn--active'}`}
        aria-pressed={!hideFinished}
        title="Include items that are done, canceled, or archived. Off by default, so only open work shows."
        onClick={onToggleHideFinished}
      >
        Show finished
      </button>

      {(result || loading || hydrating || focusEntity || focusLoading || focusError) && (
        <div className="pensieve-stats" aria-label="Summary metrics">
          {result && (
            <>
              <span className="pensieve-meta-item">{itemsLabel}</span>
              <span className="pensieve-meta-sep" aria-hidden="true">·</span>
              <span className="pensieve-meta-item">Links: {result.stats.edge_count}</span>
              <span className="pensieve-meta-sep" aria-hidden="true">·</span>
              <span className="pensieve-meta-item">Groups: {result.stats.group_count}</span>
              {waitingTotal > 0 && (
                <span
                  className="pensieve-stat-pill pensieve-stat-pill--attention"
                  title={waitingTotal > waitingLoaded ? `${waitingLoaded} loaded in this view of ${waitingTotal} matching items waiting on you` : undefined}
                >
                  {waitingLabel}
                </span>
              )}
              {(includeArchivedTasks || hiddenArchivedCount > 0) && (
                <button
                  type="button"
                  className={`pensieve-btn pensieve-btn--subtle${includeArchivedTasks ? ' pensieve-btn--active' : ''}`}
                  aria-pressed={includeArchivedTasks}
                  title="Include items that belong to archived tasks"
                  onClick={onToggleArchived}
                >
                  {includeArchivedTasks ? 'Showing archived' : `Show archived (${hiddenArchivedCount})`}
                </button>
              )}
            </>
          )}
          {(loading || hydrating || focusLoading) && (
            <span className="pensieve-stat-pill pensieve-stat-pill--loading" role="status" aria-live="polite">
              <span className="pensieve-loading-dot" aria-hidden="true" />
              {loading ? 'Loading...' : focusLoading ? 'Loading focus...' : 'Loading more...'}
            </span>
          )}
          {focusError && (
            <span className="pensieve-stat-pill pensieve-stat-pill--attention" role="status" title={focusError}>
              Showing the overview: could not load this solar system's own items
            </span>
          )}
          {focusEntity && (
            <span className="pensieve-stat-pill pensieve-stat-pill--filter">
              Linked to: {focusEntity.displayName}
              <button
                type="button"
                className="pensieve-filter-clear"
                aria-label="Clear link filter"
                onClick={onClearFocus}
              >
                Clear
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
