import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import * as checklistApi from '../../services/checklistApi';
import type { ChecklistItem } from '../../services/checklistApi';
import type { ChecklistActions } from '../../store/checklistStore';
import { setDecisionFocus, useDecisionFocus, useDecisionsLayout } from '../../store/checklistViewStore';
import DecisionCard from './DecisionCard';
import DecisionsHandled from './DecisionsHandled';
import DecisionsReview from './DecisionsReview';
import SubmitStagedBar from './SubmitStagedBar';
import {
  allOpenStaged,
  currentDecision,
  decisionState,
  isReviewingStaged,
  nextNeedingAnswer,
  openSequence,
  othersAllStaged,
  sortDecisionItems,
  splitDecisions,
  stagedDecisionIds,
  type DecisionItem,
} from './decisionPresentation';
import { describeSubmitProblems, submitStagedDecisions } from './decisionSubmit';
import { useDecisionDrafts } from './useDecisionDrafts';
import { useStickyFooterOffset } from './useStickyFooterOffset';
import { useTallestChildHeight } from './useTallestChildHeight';
import { useWheelEscalation } from '../wheelEscalation';

const noop = () => undefined;

/** The nearest ancestor that scrolls vertically: the dock's body in the run window, and the checklist window's own body in that window. */
function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

/** Brings the top of `element` back into view when the reader has scrolled it out of sight above, and never scrolls down, so a reader who is already looking at the top is not moved. */
function scrollTopIntoView(element: HTMLElement): void {
  const scroller = scrollingAncestor(element);
  if (!scroller) return;
  const edge = scroller.getBoundingClientRect().top + (parseFloat(getComputedStyle(scroller).paddingTop) || 0);
  const hiddenAbove = element.getBoundingClientRect().top - edge;
  if (hiddenAbove < 0) scroller.scrollTop += hiddenAbove;
}

interface Props {
  items: readonly ChecklistItem[];
  actions: ChecklistActions;
  /** Hands one composed message of decisions to Basil and rejects when it could not be handed over. Absent when nothing can receive one. */
  deliver?: (text: string, itemIds: string[]) => Promise<unknown>;
  /** Called once a submit has handed every message to Basil with nothing left over, after the decisions have been marked as sent. A submit that returned, stuck or skipped any decision does not call it, because the reader still has something to read here. */
  onAllSent?: () => void;
}

function errorText(error: unknown): string {
  if (checklistApi.isChecklistConflict(error)) return 'Basil changed this while you were answering. The latest version is shown, so check it and answer again.';
  return error instanceof Error ? error.message : 'That could not be saved.';
}

/** Every proposal Basil has raised on this chain's checklist, answered one at a time or staged and sent together. The reader chooses between one list of every decision and one card at a time, where answering, staging or skipping a card moves on to the next one that still needs an answer. */
export default function DecisionsSection({ items, actions, deliver, onAllSent }: Props) {
  const drafts = useDecisionDrafts();
  const layout = useDecisionsLayout();
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const focusedId = useDecisionFocus();
  const listRef = useRef<HTMLUListElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusReviewRef = useRef(false);
  const reviewArrived = useCallback(() => { focusReviewRef.current = false; }, []);
  const everyDecision = sortDecisionItems(items, drafts.skipped);
  const { active, handled } = splitDecisions(items, drafts.skipped);
  const sequence = openSequence(items);
  const single = layout === 'single' && sequence.length > 0;
  const reviewing = single && isReviewingStaged(sequence, focusedId);
  const current = single && !reviewing ? currentDecision(sequence, focusedId, drafts.skipped) : undefined;
  const shown = single ? (current ? [current] : []) : active;
  // Stepping from one card to the next must not move the actions under them, so the card on show is given the room of the tallest open decision. Hidden copies of every open decision are measured for that, and only when there is more than one, because one card has nothing to match.
  const measureRef = useRef<HTMLUListElement>(null);
  const reserveRoom = Boolean(current) && sequence.length > 1;
  const tallestCard = useTallestChildHeight(measureRef, reserveRoom, sequence.map(item => item.id).join('|'));
  const nothingWaiting = active.length === 0;
  const skippedAllLeft = single && !reviewing && nextNeedingAnswer(sequence, '', drafts.skipped) === null;
  const stagedIds = stagedDecisionIds(active);
  const showDone = nothingWaiting || skippedAllLeft;
  const canReturnToReview = single && !reviewing && allOpenStaged(sequence);
  // Moving to another card, or to the staged answers, starts at the top of the decisions. The next card may be shorter than the one the reader had scrolled down through to reach its buttons, and staying at the same offset would leave them below the question it is asking.
  const placeKey = single ? (current?.id ?? (reviewing ? 'review' : '')) : '';
  const placedKeyRef = useRef(placeKey);
  useLayoutEffect(() => {
    if (placedKeyRef.current === placeKey) return;
    placedKeyRef.current = placeKey;
    if (rootRef.current) scrollTopIntoView(rootRef.current);
  }, [placeKey]);
  useListReorderAnimation(listRef, shown.map(item => item.id));
  // The panel's own sections slide when the list above them grows or shrinks, and a section that arrives or leaves fades. The staged bar is not one of them, because it eases its own height.
  useListReorderAnimation(rootRef, [...(message ? ['message'] : []), 'list', ...(reviewing ? ['review'] : []), ...(canReturnToReview ? ['back'] : []), ...(showDone ? ['done'] : []), ...(handled.length > 0 ? ['handled'] : [])]);
  const titleFor = (itemId: string) => items.find(item => item.id === itemId)?.title ?? 'An item';
  // A long proposal scrolls inside its card; once it reaches its end the same scroll carries on through the panel, and back up the same way.
  useWheelEscalation(rootRef, everyDecision.length > 0);
  // The card's actions float above the staged-answers bar, so the bar's height is published for them to sit on.
  useStickyFooterOffset(rootRef, '.decisions__submit-region', '--decisions-footer-offset', everyDecision.length > 0);

  /** Runs one request for some cards and reports whether it worked, so a card moves on only when its answer was kept. */
  async function guarded(itemIds: string[], work: () => Promise<void>): Promise<boolean> {
    setMessage(null);
    setBusyIds(previous => new Set([...previous, ...itemIds]));
    try {
      await work();
      return true;
    } catch (error) {
      setMessage(errorText(error));
      return false;
    } finally {
      setBusyIds(previous => new Set([...previous].filter(id => !itemIds.includes(id))));
    }
  }

  /** In one-at-a-time view, moves on to the next card that needs an answer. When there is none and every other open decision is staged, this card was the last one answered, so it moves to the list of staged answers; otherwise it stays on this card. `answered` is false for a skip, which leaves this card without an answer. */
  function advanceFrom(item: DecisionItem, answered = true) {
    if (!single) return;
    const next = nextNeedingAnswer(sequence, item.id, drafts.skipped);
    if (next) setDecisionFocus(next);
    else if (answered && othersAllStaged(sequence, item.id)) {
      focusReviewRef.current = true;
      setDecisionFocus(null);
    } else setDecisionFocus(item.id);
  }

  /** Sends the staged answers of some cards and reports whether every one was handed to Basil. */
  async function submit(itemIds: string[]): Promise<boolean> {
    if (!deliver) return false;
    setSending(true);
    let allSent = false;
    await guarded(itemIds, async () => {
      const outcome = await submitStagedDecisions(actions, itemIds, deliver);
      const problems = describeSubmitProblems(outcome, titleFor);
      setMessage(problems);
      allSent = problems === null;
    });
    setSending(false);
    if (allSent) onAllSent?.();
    return allSent;
  }

  function stage(item: DecisionItem) {
    return actions.stageDecision(item.id, item.proposal.revision, drafts.answerFor(item), item.revision);
  }

  async function stageThenSubmit(item: DecisionItem): Promise<boolean> {
    if (decisionState(item) !== 'staged' || JSON.stringify(item.decision?.answer) !== JSON.stringify(drafts.answerFor(item))) {
      const kept = await guarded([item.id], async () => { await stage(item); });
      if (!kept) return false;
    }
    return submit([item.id]);
  }

  function renderCard(item: DecisionItem) {
    return (
      <DecisionCard
        key={item.id}
        item={item}
        answer={drafts.answerFor(item)}
        skipped={drafts.skipped.has(item.id)}
        busy={busyIds.has(item.id) || sending}
        canSubmit={Boolean(deliver)}
        onAnswerChange={answer => drafts.setAnswer(item, answer)}
        onStage={() => void guarded([item.id], async () => { await stage(item); }).then(kept => { if (kept) advanceFrom(item); })}
        onUnstage={() => void guarded([item.id], async () => { await actions.unstageDecision(item.id); })}
        onSubmitNow={() => void stageThenSubmit(item).then(sent => { if (sent) advanceFrom(item); })}
        onToggleSkipped={() => {
          const skipping = !drafts.skipped.has(item.id);
          drafts.toggleSkipped(item.id);
          if (skipping) advanceFrom(item, false);
        }}
        onReturnToStaged={() => void guarded([item.id], async () => { await actions.revertDecisions([item.id]); })}
        onDismiss={() => void guarded([item.id], async () => { await actions.updateItem(item.id, { status: 'dropped', expected_revision: item.revision }); }).then(kept => { if (kept) advanceFrom(item); })}
        onRestore={() => void guarded([item.id], async () => { await actions.updateItem(item.id, { status: 'waiting_user', expected_revision: item.revision }); })}
      />
    );
  }

  /** A copy of a card for measuring only: it shows what the real one would, answers and all, and does nothing. */
  function renderMeasuringCard(item: DecisionItem) {
    return (
      <DecisionCard
        key={item.id}
        item={item}
        answer={drafts.answerFor(item)}
        skipped={drafts.skipped.has(item.id)}
        busy={false}
        canSubmit={Boolean(deliver)}
        onAnswerChange={noop}
        onStage={noop}
        onUnstage={noop}
        onSubmitNow={noop}
        onToggleSkipped={noop}
        onReturnToStaged={noop}
        onDismiss={noop}
        onRestore={noop}
      />
    );
  }

  if (everyDecision.length === 0) {
    return <p className="checklist-window__quiet">Basil has not asked you to decide anything on this checklist.</p>;
  }

  return (
    <div className="decisions" ref={rootRef}>
      {message && <p className="checklist-window__message" role="alert" data-flip-key="message">{message}</p>}
      <ul
        className={`decisions__list${shown.length === 0 ? ' is-empty' : ''}${reserveRoom ? ' decisions__list--reserved' : ''}${single ? ' decisions__list--single' : ''}`}
        style={reserveRoom && tallestCard > 0 ? { minHeight: tallestCard } : undefined}
        aria-label="Decisions"
        aria-hidden={shown.length === 0 ? true : undefined}
        data-flip-key="list"
        ref={listRef}
      >
        {shown.map(renderCard)}
      </ul>
      {reserveRoom && (
        <ul className="decisions__measure" ref={measureRef} aria-hidden="true" inert="">
          {sequence.map(renderMeasuringCard)}
        </ul>
      )}
      {reviewing && (
        <DecisionsReview
          items={sequence}
          onChange={setDecisionFocus}
          onSubmit={deliver && !sending ? () => void submit(stagedIds) : undefined}
          focusOnArrival={focusReviewRef.current}
          onArrived={reviewArrived}
        />
      )}
      {canReturnToReview && (
        <div className="decisions__review-link" data-flip-key="back">
          <button type="button" className="checklist-button" onClick={() => { focusReviewRef.current = true; setDecisionFocus(null); }}>Back to the staged answers</button>
        </div>
      )}
      {nothingWaiting && (
        <p className="decisions__done" role="status" data-flip-key="done">Nothing is waiting for an answer now. Finished decisions are under Handled.</p>
      )}
      {!nothingWaiting && !reviewing && skippedAllLeft && (
        <p className="decisions__done" role="status" data-flip-key="done">Nothing is waiting for an answer now. Send your staged answers when you are ready, or use the arrows to look at a decision you skipped.</p>
      )}
      <DecisionsHandled items={handled} renderCard={renderCard} />
      <CollapsiblePresence visible={stagedIds.length > 0} className="decisions__submit-region">
        <SubmitStagedBar stagedCount={stagedIds.length} busy={sending} canSubmit={Boolean(deliver)} onSubmit={() => void submit(stagedIds)} />
      </CollapsiblePresence>
    </div>
  );
}
