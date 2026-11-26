import { useCallback, useSyncExternalStore } from 'react';
import type { ChecklistAnswer } from '../../services/checklistApi';
import {
  getDecisionDraftState,
  setDecisionDraft,
  subscribeDecisionDrafts,
  toggleDecisionSkipped,
} from '../../store/decisionDraftStore';
import { initialAnswer, type DecisionItem } from './decisionPresentation';

export interface DecisionDrafts {
  /** The answer shown on a card: what the reader is typing, otherwise the staged answer, otherwise nothing. */
  answerFor: (item: DecisionItem) => ChecklistAnswer;
  setAnswer: (item: DecisionItem, answer: ChecklistAnswer) => void;
  /** Cards the reader chose to skip. A skipped card stays open; it only sorts below the others. */
  skipped: ReadonlySet<string>;
  toggleSkipped: (itemId: string) => void;
}

/** What the reader has typed on decision cards but not yet staged. It is kept in the page, not in a component, so the cards in the request and the cards in the checklist window show the same answer in progress, and neither closing a tab nor moving decisions between them loses it. */
export function useDecisionDrafts(): DecisionDrafts {
  const { drafts, skipped } = useSyncExternalStore(subscribeDecisionDrafts, getDecisionDraftState, getDecisionDraftState);

  const answerFor = useCallback((item: DecisionItem): ChecklistAnswer => {
    const draft = drafts[item.id];
    return draft && draft.revision === item.proposal.revision ? draft.answer : initialAnswer(item);
  }, [drafts]);

  const setAnswer = useCallback((item: DecisionItem, answer: ChecklistAnswer) => {
    setDecisionDraft(item.id, { revision: item.proposal.revision, answer });
  }, []);

  return { answerFor, setAnswer, skipped, toggleSkipped: toggleDecisionSkipped };
}
