import { memo, useCallback, useMemo } from 'react';
import type { AgentTaskHistoryItem, StepDetailEntry } from '../../types';
import { HistoryCard } from './HistoryCard';
import { TurnLabel } from './TurnLabel';
import { resolveTurnStatus } from './turnPresentation';

interface HistoryTurnBlockProps {
  item: AgentTaskHistoryItem;
  label: string;
  rootTaskId: string;
  isFocused: boolean;
  isExpanded: boolean;
  selectedDetailId: string | null;
  /** Set only on the turn a jump is headed for, so every other turn keeps the same props. */
  revealNonce?: number;
  revealEntryId?: string;
  /** These three must keep their identity across renders, or every earlier turn renders again with them. */
  onFocusRun?: (runId: string) => void;
  onToggleTurn: (runId: string) => void;
  onSelectDetail: (ownerTaskId: string, detail: StepDetailEntry, isLatest: boolean) => void;
}

/**
 * One earlier turn of the thread: its label and its card. It renders again only when its own props change, so a long chain does not render every earlier turn each time the current turn streams, a section opens, or the pane resizes.
 */
export const HistoryTurnBlock = memo(function HistoryTurnBlock({
  item,
  label,
  rootTaskId,
  isFocused,
  isExpanded,
  selectedDetailId,
  revealNonce,
  revealEntryId,
  onFocusRun,
  onToggleTurn,
  onSelectDetail,
}: HistoryTurnBlockProps) {
  const toggle = useCallback(() => onToggleTurn(item.id), [onToggleTurn, item.id]);
  const selectDetail = useCallback(
    (detail: StepDetailEntry, isLatest: boolean) => onSelectDetail(item.id, detail, isLatest),
    [onSelectDetail, item.id],
  );
  const revealInteraction = useMemo(
    () => (revealNonce !== undefined && revealEntryId !== undefined ? { nonce: revealNonce, entryId: revealEntryId } : null),
    [revealNonce, revealEntryId],
  );
  return (
    <div className="turn-block">
      <TurnLabel
        runId={item.id}
        label={label}
        status={resolveTurnStatus(item)}
        isFocused={isFocused}
        onFocusRun={onFocusRun}
      />
      <HistoryCard
        item={item}
        rootTaskId={rootTaskId}
        isExpanded={isExpanded}
        onToggle={toggle}
        selectedDetailId={selectedDetailId}
        onSelectDetail={selectDetail}
        revealInteraction={revealInteraction}
      />
    </div>
  );
});
