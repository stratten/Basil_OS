import { useMemo } from 'react';
import type { ThinkingSegment } from '../../types';
import EarlierWorkRow, { type EarlierWorkReveal } from './EarlierWorkRow';
import { splitSettledWork } from './earlierWork';
import { ReasoningWithInteractions } from './InteractionExchange';
import type { UserInteraction } from './userInteractions';

/**
 * The reasoning and requests of the latest turn. While the turn runs, all of it stays on the page: the reasoning passes and every command, question, and note are visible progress, and a command that deserves a second look, even one that was approved automatically, is easy to spot.
 * Once the turn has its result, or the run has ended without one, it folds into the same row an earlier turn uses, so a finished turn reads the same whether it is the latest or an earlier one. A request still waiting for the reader is never folded away.
 * The row opens for a jump to a decision inside it, as it does for an earlier turn.
 */
export default function CurrentTurnWork({
  segments,
  interactions,
  isLive,
  isRunActive,
  collapseForResponse,
  runComplete,
  folded,
  reveal = null,
}: {
  segments: ThinkingSegment[];
  interactions: UserInteraction[];
  isLive: boolean;
  isRunActive?: boolean;
  collapseForResponse: boolean;
  runComplete: boolean;
  /** The turn has its result, or the run has ended: the settled work belongs in the row. */
  folded: boolean;
  reveal?: EarlierWorkReveal | null;
}) {
  const split = useMemo(() => splitSettledWork(segments, interactions), [segments, interactions]);

  if (!folded) {
    return (
      <ReasoningWithInteractions
        segments={segments}
        interactions={interactions}
        isLive={isLive}
        isRunActive={isRunActive}
        collapseForResponse={collapseForResponse}
        runComplete={runComplete}
      />
    );
  }

  return (
    <>
      <EarlierWorkRow segments={split.folded.segments} interactions={split.folded.interactions} reveal={reveal}>
        <ReasoningWithInteractions
          segments={split.folded.segments}
          interactions={split.folded.interactions}
          isLive={false}
          collapseForResponse={false}
        />
      </EarlierWorkRow>
      {split.visible.interactions.length > 0 && (
        <ReasoningWithInteractions
          segments={[]}
          interactions={split.visible.interactions}
          isLive={isLive}
          isRunActive={isRunActive}
          collapseForResponse={collapseForResponse}
          runComplete={runComplete}
        />
      )}
    </>
  );
}
