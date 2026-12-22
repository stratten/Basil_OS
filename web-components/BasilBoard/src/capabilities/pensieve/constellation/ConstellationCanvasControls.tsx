import { LARGE_MAP_DETAIL_LEVEL } from './constellationDetailLevels';

/** How much the map draws, and how to change it. Each level loads more items and raises every layout cap with it, so what the count says is what the map can draw. */
export interface ConstellationDetailControl {
  level: number;
  /** The lowest level, below the default: each step down draws fewer of the loaded items. */
  minLevel: number;
  maxLevel: number;
  /** True when the view has more matching items than are loaded, so the next level can bring in items that are not yet known. */
  moreResultsAvailable: boolean;
  loading: boolean;
  onChange: (level: number) => void;
}

export interface ConstellationDetailControlsProps {
  detail: ConstellationDetailControl;
  /** Items the map draws right now, and the items it could draw from what is loaded. */
  drawnCount: number;
  candidateCount: number;
}

/** Show less and show more, with the count they change. They sit before zoom in the map's control group, and are always available the way zoom is. */
export function ConstellationDetailControls({ detail, drawnCount, candidateCount }: ConstellationDetailControlsProps) {
  const level = detail.level;
  const canShowLess = level > detail.minLevel;
  const canShowMore = level < detail.maxLevel && (detail.moreResultsAvailable || drawnCount < candidateCount);
  const countsMore = detail.moreResultsAvailable ? '+' : '';
  const isLargeMap = level >= LARGE_MAP_DETAIL_LEVEL;
  return (
    <>
      <button
        type="button"
        className="pensieve-btn pensieve-btn--subtle"
        disabled={!canShowLess}
        title="Draw fewer items, keeping the newest and most urgent, to narrow the map to what needs you most"
        onClick={() => detail.onChange(level - 1)}
      >
        Show less
      </button>
      <span
        className="constellation-draw-count"
        title="Items drawn on the map, out of the items loaded for this view. A plus means the view has more matching items that are not loaded yet."
      >
        {drawnCount} of {candidateCount}{countsMore}
      </span>
      <button
        type="button"
        className="pensieve-btn pensieve-btn--subtle"
        disabled={!canShowMore || detail.loading}
        title={canShowMore
          ? 'Draw more items, loading more of the view when needed. A bigger map can run slower.'
          : 'Everything this view can draw is already on the map'}
        onClick={() => detail.onChange(level + 1)}
      >
        {detail.loading ? 'Loading...' : 'Show more'}
      </button>
      {isLargeMap && (
        <span
          className="constellation-large-map"
          title="Drawing this many items can slow the map down. Show less to lighten it."
        >
          Large map
        </span>
      )}
      <span className="constellation-controls-divider" aria-hidden="true" />
    </>
  );
}

export interface ConstellationLinksToggleProps {
  showLinks: boolean;
  onShowLinksChange: (show: boolean) => void;
}

/** Shows or hides the lines between items, which are visual noise when a task has dozens of items in the same state. Sits beside the reset button. */
export function ConstellationLinksToggle({ showLinks, onShowLinksChange }: ConstellationLinksToggleProps) {
  return (
    <button
      type="button"
      className={`pensieve-seg-btn${showLinks ? ' pensieve-seg-btn--active' : ''}`}
      aria-pressed={showLinks}
      title={showLinks ? 'Hide the lines between items' : 'Show the lines between items'}
      onClick={() => onShowLinksChange(!showLinks)}
    >
      Links
    </button>
  );
}
