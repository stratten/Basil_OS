import type { ChecklistItem } from '../../services/checklistApi';
import { setDecisionFocus, useDecisionFocus, useDecisionsLayout, type DecisionsLayout } from '../../store/checklistViewStore';
import { currentDecision, isReviewingStaged, openSequence } from './decisionPresentation';
import { useDecisionDrafts } from './useDecisionDrafts';

export interface DecisionNavigation {
  layout: DecisionsLayout;
  /** Whether there is more than one decision, so a choice between the list and one at a time means something. */
  canChooseLayout: boolean;
  /** Where the reader is in one-at-a-time view. Absent in list view. */
  position?: { index: number; total: number; onPrevious?: () => void; onNext?: () => void };
}

/** Where the reader is among the decisions. The arrows in a header and the cards in the body read it from the same place, so they never disagree. */
export function useDecisionNavigation(items: readonly ChecklistItem[]): DecisionNavigation {
  const layout = useDecisionsLayout();
  const focusedId = useDecisionFocus();
  const drafts = useDecisionDrafts();
  const sequence = openSequence(items);
  const reviewing = isReviewingStaged(sequence, focusedId);
  const current = layout === 'single' && !reviewing ? currentDecision(sequence, focusedId, drafts.skipped) : undefined;
  const index = current ? sequence.indexOf(current) : -1;
  return {
    layout,
    canChooseLayout: sequence.length > 1,
    position: current
      ? {
          index,
          total: sequence.length,
          onPrevious: index > 0 ? () => setDecisionFocus(sequence[index - 1].id) : undefined,
          onNext: index < sequence.length - 1 ? () => setDecisionFocus(sequence[index + 1].id) : undefined,
        }
      : undefined,
  };
}
