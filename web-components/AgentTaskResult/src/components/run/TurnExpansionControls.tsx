import { Chevron } from '@shared/icons/Chevron';
import type { ChainExpansionMode } from '../../app/display/chainExpansionPreference';

interface Props {
  mode: ChainExpansionMode;
  priorTurnCount: number;
  expandedCount: number;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}

// Outward chevrons mean expand all and inward chevrons mean collapse all, matching the Swavigator title bar. Each glyph is a pair of the shared chevron, stacked, so the rail's chevrons all share one angle.
function ChevronPair({ top, bottom }: { top: 'up' | 'down'; bottom: 'up' | 'down' }) {
  const overlap = { margin: 'calc(-5px * var(--text-scale, 1)) 0' };
  return (
    <span aria-hidden="true" style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center' }}>
      <Chevron direction={top} size={12} strokeWidth={1.25} style={overlap} />
      <Chevron direction={bottom} size={12} strokeWidth={1.25} style={overlap} />
    </span>
  );
}

function ExpandAllGlyph() {
  return <ChevronPair top="up" bottom="down" />;
}

function CollapseAllGlyph() {
  return <ChevronPair top="down" bottom="up" />;
}

/**
 * Expand all and collapse all for the earlier turns of a chain, at the foot of the run rail. The two buttons sit side by side in the corner so they fit the rail's width, and a click on them is not a click on the rail, which would open the run overview.
 * Single mode can only ever show one open turn, so it offers just a collapse button while one is open.
 */
export function TurnExpansionControls({ mode, priorTurnCount, expandedCount, onExpandAll, onCollapseAll }: Props) {
  if (priorTurnCount === 0) return null;
  const showExpandAll = mode === 'multiple';
  if (!showExpandAll && expandedCount === 0) return null;
  return (
    <div className="turn-expansion-controls" role="group" aria-label="Earlier turns" onClick={event => event.stopPropagation()}>
      {showExpandAll && (
        <button
          type="button"
          className="turn-expansion-button"
          title="Expand all earlier turns"
          aria-label="Expand all earlier turns"
          disabled={expandedCount >= priorTurnCount}
          onClick={onExpandAll}
        >
          <ExpandAllGlyph />
        </button>
      )}
      <button
        type="button"
        className="turn-expansion-button"
        title="Collapse all earlier turns"
        aria-label="Collapse all earlier turns"
        disabled={expandedCount === 0}
        onClick={onCollapseAll}
      >
        <CollapseAllGlyph />
      </button>
    </div>
  );
}
