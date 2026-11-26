import type { ChecklistAnswer } from '../services/checklistApi';

/** What the reader typed on a decision card for one proposal revision. A draft for an older revision is ignored. */
export interface DecisionDraft {
  revision: number;
  answer: ChecklistAnswer;
}

export interface DecisionDraftState {
  drafts: Readonly<Record<string, DecisionDraft>>;
  /** Cards the reader chose to skip. A skipped card stays open; it only sorts below the others. */
  skipped: ReadonlySet<string>;
}

const EMPTY: DecisionDraftState = { drafts: {}, skipped: new Set() };

let state: DecisionDraftState = EMPTY;
const listeners = new Set<() => void>();

function publish(next: DecisionDraftState) {
  state = next;
  listeners.forEach(listener => listener());
}

export function subscribeDecisionDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDecisionDraftState(): DecisionDraftState {
  return state;
}

export function setDecisionDraft(itemId: string, draft: DecisionDraft): void {
  publish({ ...state, drafts: { ...state.drafts, [itemId]: draft } });
}

export function toggleDecisionSkipped(itemId: string): void {
  const skipped = new Set(state.skipped);
  if (skipped.has(itemId)) skipped.delete(itemId);
  else skipped.add(itemId);
  publish({ ...state, skipped });
}

/** Test seam: forget every draft and skip. */
export function resetDecisionDraftsForTests(): void {
  publish(EMPTY);
}
