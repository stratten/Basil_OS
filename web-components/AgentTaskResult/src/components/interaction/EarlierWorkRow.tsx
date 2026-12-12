import { useId, useMemo, useState, type ReactNode } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import ExecutionDisclosureChevron from '@shared/disclosure/ExecutionDisclosureChevron';
import type { ThinkingSegment } from '../../types';
import { earlierWorkCounts, summarizeEarlierWork } from './earlierWork';
import type { UserInteraction } from './userInteractions';

/** A jump to one decision inside the turn, from the run map or a search hit. `nonce` tells a new jump from the one already handled. */
export interface EarlierWorkReveal {
  nonce: number;
  entryId: string;
}

/**
 * One row standing in for everything an earlier turn did between its request and its activity: every reasoning pass, every command it asked to run, and every question it put to the reader.
 * It says how many of each there were, and opens to the original reasoning and cards in the order they happened, so nothing is hidden, only folded. A turn with nothing to fold draws nothing.
 * A jump to a decision inside the row opens it, because the decision would not be on the page to scroll to otherwise. The row eases open and closed with the shared `CollapsiblePresence`, which mounts the folded cards only while the row is open or closing.
 */
export default function EarlierWorkRow({
  segments,
  interactions,
  reveal = null,
  children,
}: {
  segments: readonly ThinkingSegment[];
  interactions: readonly UserInteraction[];
  reveal?: EarlierWorkReveal | null;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [handledRevealNonce, setHandledRevealNonce] = useState<number | null>(null);
  const regionId = useId();
  const counts = useMemo(() => earlierWorkCounts(summarizeEarlierWork(segments, interactions)), [segments, interactions]);

  // Adjusting state while rendering, not in an effect, so the cards are already on the page when the navigation that asked for one looks for it.
  if (reveal && reveal.nonce !== handledRevealNonce) {
    setHandledRevealNonce(reveal.nonce);
    if (interactions.some(interaction => interaction.entryId === reveal.entryId)) setExpanded(true);
  }

  if (counts.length === 0) return null;

  return (
    <section className={`earlier-work-row${expanded ? ' is-expanded' : ''}`} aria-label={`Reasoning and requests, ${counts.join(', ')}`}>
      <button
        type="button"
        className="earlier-work-row__toggle"
        aria-expanded={expanded}
        aria-controls={regionId}
        onClick={() => setExpanded(current => !current)}
      >
        <span className="earlier-work-row__title">Reasoning and requests</span>
        <span className="earlier-work-row__counts">
          {counts.map(count => <span key={count} className="earlier-work-row__count">{count}</span>)}
        </span>
        <ExecutionDisclosureChevron expanded={expanded} color="var(--text-primary)" />
      </button>
      <CollapsiblePresence visible={expanded} id={regionId}>
        <div className="earlier-work-row__body">
          {children}
        </div>
      </CollapsiblePresence>
    </section>
  );
}
