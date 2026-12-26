import { useState } from 'react';
import ExpandableMaxHeight from '@shared/disclosure/ExpandableMaxHeight';
import '@shared/disclosure/expandable-max-height.css';
import { relativeAge } from '@shared/graph/entityDetailsFormat';
import HomeMarkdown from '../../../home/HomeMarkdown';
import type { EntityDetailLatestResult } from '../entityDetailsApi';
import './inspector-latest-result.css';

/** Lines of the result shown before Show more. The inspector text has a line height of 1.5, so the folded height is this many lines in the text's own units. */
export const LATEST_RESULT_CLAMP_LINES = 6;
const COLLAPSED_HEIGHT = { em: LATEST_RESULT_CLAMP_LINES * 1.5 };

interface InspectorLatestResultProps {
  result: EntityDetailLatestResult;
  /** Opens the task window, where the whole result and its files are. Omitted when the host cannot open tasks. */
  onOpenTask?: () => void;
}

function statusLabel(status: string | null): string | null {
  if (!status) return null;
  const spaced = status.replace(/_/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : null;
}

/** The agent task's latest result, in full and rendered as Markdown, folded to about six lines with Show more, which opens it in a box that scrolls when the result is long. It stands in for the one-line preview the graph node carries, so reading the answer does not need a modal or a trip to the task window. */
export default function InspectorLatestResult({ result, onOpenTask }: InspectorLatestResultProps) {
  const [expanded, setExpanded] = useState(false);
  // Whether folding hides anything is measured from the rendered text, so Show more appears exactly when there is more to show.
  const [overflows, setOverflows] = useState(false);
  const clampable = overflows || expanded;
  const age = result.timestamp ? relativeAge(result.timestamp) : null;
  const meta = [
    result.turn_count > 1 ? `Turn ${result.turn_number} of ${result.turn_count}` : null,
    statusLabel(result.status),
    age,
  ].filter(Boolean).join(' · ');

  return (
    <div className="constellation-inspector__section constellation-inspector__latest-result" aria-label="Latest result">
      <div className="constellation-inspector__latest-result-header">
        <h4 className="constellation-inspector__section-label">Latest result</h4>
        {meta && <span className="constellation-inspector__latest-result-meta">{meta}</span>}
      </div>
      <div className="constellation-inspector__summary">
        <ExpandableMaxHeight
          expanded={expanded}
          collapsedHeight={COLLAPSED_HEIGHT}
          contentClassName={`constellation-inspector__latest-result-content${overflows ? ' has-overflow' : ''}`}
          contentKey={result.text}
          onOverflowChange={setOverflows}
        >
          <div className="constellation-inspector__latest-result-scroll">
            <HomeMarkdown content={result.text} variant="task" />
          </div>
        </ExpandableMaxHeight>
      </div>
      {!result.is_latest_turn && (
        <p className="constellation-inspector__latest-result-note">The newest turn has not produced a result yet. This is the answer from turn {result.turn_number}.</p>
      )}
      <div className="constellation-inspector__latest-result-actions">
        {clampable && (
          <button type="button" className="shared-graph-link-btn" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
        {result.truncated && onOpenTask && (
          <button type="button" className="shared-graph-link-btn" onClick={onOpenTask} title="This result is longer than the inspector shows. Open the task to read all of it.">
            Open the full result
          </button>
        )}
      </div>
    </div>
  );
}
