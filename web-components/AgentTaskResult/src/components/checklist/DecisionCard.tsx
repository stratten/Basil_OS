import { useId, useRef, useState, type KeyboardEvent } from 'react';
import DisclosureSection from '@shared/disclosure/DisclosureSection';
import type { ChecklistAnswer } from '../../services/checklistApi';
import MarkdownRenderer from '../MarkdownRenderer';
import { DecisionActions, DecisionButton } from '../interaction/DecisionButton';
import {
  ApproveCircleIcon,
  ContinueCircleIcon,
  DenyCircleIcon,
  DismissCircleIcon,
  RetryCircleIcon,
  SkipCircleIcon,
} from '@shared/windowChrome/CircleControlIcons';
import {
  DECISION_TEXT_MAX_CHARS,
  answerLine,
  decisionOptions,
  decisionState,
  hasSuggestion,
  isAnswerComplete,
  isSuggestionLive,
  optionsFitOnOneLine,
  toggleOption,
  type DecisionItem,
} from './decisionPresentation';

interface Props {
  item: DecisionItem;
  /** What the card shows as chosen or typed. */
  answer: ChecklistAnswer;
  skipped: boolean;
  /** A request for this card is in flight. */
  busy: boolean;
  /** False when nothing can receive a submitted decision right now, so the card can still stage but not send. */
  canSubmit: boolean;
  onAnswerChange: (answer: ChecklistAnswer) => void;
  onStage: () => void;
  onUnstage: () => void;
  onSubmitNow: () => void;
  onToggleSkipped: () => void;
  onReturnToStaged: () => void;
  /** Drops the checklist item, so the decision leaves the list and the count. */
  onDismiss: () => void;
  /** Puts a dismissed item back among the decisions that need an answer. */
  onRestore: () => void;
}

const STATE_TAG: Record<ReturnType<typeof decisionState>, string> = {
  undecided: 'Needs your answer',
  replaced: 'Replaced by Basil',
  staged: 'Staged',
  submitted: 'Sent to Basil',
  closed: 'Done',
};

function stateTag(item: DecisionItem, state: ReturnType<typeof decisionState>): string {
  return state === 'closed' && item.status === 'dropped' ? 'Dismissed' : STATE_TAG[state];
}

/** One proposal Basil raised on a checklist item: the question, what it proposes, the answer controls, and the actions that stage, send or skip it. Choices and the free-text "Other" field follow the same layout as every other question Basil asks, and the actions are the shared icon decision buttons. */
export default function DecisionCard({
  item, answer, skipped, busy, canSubmit, onAnswerChange, onStage, onUnstage, onSubmitNow, onToggleSkipped, onReturnToStaged, onDismiss, onRestore,
}: Props) {
  const { proposal } = item;
  const state = decisionState(item);
  const editable = state === 'undecided' || state === 'replaced' || state === 'staged';
  const [showDetails, setShowDetails] = useState(editable);
  const groupId = useId();
  const cardRef = useRef<HTMLLIElement>(null);
  const complete = isAnswerComplete(proposal, answer);
  const stagedAnswer = state === 'staged' ? item.decision?.answer : undefined;
  const changed = stagedAnswer !== undefined && JSON.stringify(stagedAnswer) !== JSON.stringify(answer);
  const options = decisionOptions(proposal);
  const textOnly = proposal.input_type === 'text';
  const multiple = !textOnly && proposal.input_type !== 'yes_no' && proposal.allow_multiple;
  const indicator = multiple ? 'checkbox' : 'radio';
  // A suggestion that names options and nothing else is marked on those options, where the reader is choosing. Any other suggestion (typed text, or text with options) is offered as one tappable line between the proposal and the answer controls. Either way it stays marked only while it is the live offer, and choosing or typing anything else removes it.
  const suggestionLive = editable && isSuggestionLive(proposal, answer);
  const suggestedOptions = !textOnly && !proposal.suggested.text.trim() ? proposal.suggested.selected.filter(option => options.includes(option)) : [];
  const markSuggestionOnOptions = suggestedOptions.length > 0;

  /** Picking a choice or using the suggestion leaves focus on the page, because WebKit does not focus a button when it is clicked, and then Command-Return would never reach the card. The card takes focus instead, unless a text field in it already has it, so the shortcut works without clicking into the Other box. */
  function keepFocusOnCard() {
    const card = cardRef.current;
    if (!card) return;
    const active = document.activeElement;
    if (active && card.contains(active) && active.matches('textarea, input')) return;
    card.focus({ preventScroll: true });
  }

  /** Command-Return, like the other answer boxes, stages what the card shows from wherever focus is on the card. It does nothing when the Stage answer button would be disabled, or when the staged answer is already the one shown. */
  function stageFromKeyboard(event: KeyboardEvent<HTMLLIElement>) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
    if (!editable || busy || !complete || (state === 'staged' && !changed)) return;
    event.preventDefault();
    onStage();
  }

  return (
    <li ref={cardRef} tabIndex={-1} className={`decision-card is-${state}${skipped ? ' is-skipped' : ''}`} data-flip-key={item.id} aria-label={`${item.title}: ${stateTag(item, state)}`} onKeyDown={stageFromKeyboard}>
      <header className="decision-card__header">
        <span className="decision-card__title">{item.title}</span>
        <span className={`decision-card__tag decision-card__tag--${state}`}>{stateTag(item, state)}</span>
      </header>
      <div className="decision-card__ask">
        <p className="decision-card__prompt" id={`${groupId}-prompt`}>{proposal.prompt}</p>
        {proposal.why_user_decides && <p className="decision-card__reason">{proposal.why_user_decides}</p>}
      </div>
      {state === 'replaced' && (
        <p className="decision-card__notice" role="status">Basil replaced this proposal, so the answer you staged no longer applies. Answer it again.</p>
      )}
      {proposal.details_markdown && (
        <DisclosureSection
          className="checkpoint-details"
          summaryClassName="checkpoint-details-summary"
          bodyClassName="checkpoint-prompt checkpoint-details-body decision-card__markdown"
          summary={showDetails ? 'Hide what Basil proposed' : 'Show what Basil proposed'}
          open={showDetails}
          onOpenChange={setShowDetails}
        >
          <MarkdownRenderer content={proposal.details_markdown} variant="checkpoint" />
        </DisclosureSection>
      )}

      {suggestionLive && hasSuggestion(proposal) && !markSuggestionOnOptions && (
        <button
          type="button"
          className={`decision-card__suggestion${answerLine(answer) === answerLine(proposal.suggested) ? ' is-accepted' : ''}`}
          disabled={busy}
          title="use Basil's suggested answer without sending it"
          onClick={() => {
            onAnswerChange(proposal.suggested);
            keepFocusOnCard();
          }}
        >
          <span className="decision-card__suggestion-tag">Suggested</span>
          <span className="decision-card__suggestion-text">{answerLine(proposal.suggested)}</span>
        </button>
      )}

      {editable && !textOnly && (
        <div className="checkpoint-choice-with-clarification">
          {multiple && <p className="checkpoint-choice-hint">Select all that apply.</p>}
          <div
            className={`checkpoint-options${optionsFitOnOneLine(options) ? ' checkpoint-options--inline' : ''}`}
            role={multiple ? 'group' : 'radiogroup'}
            aria-labelledby={`${groupId}-prompt`}
          >
            {options.map(option => {
              const chosen = answer.selected.includes(option);
              const suggestedHere = suggestionLive && markSuggestionOnOptions && suggestedOptions.includes(option);
              return (
                <button
                  key={option}
                  type="button"
                  role={multiple ? 'checkbox' : 'radio'}
                  aria-checked={chosen}
                  className={`checkpoint-choice-card${chosen ? ' selected' : ''}${suggestedHere ? ' suggested' : ''}`}
                  disabled={busy}
                  onClick={() => {
                    onAnswerChange(toggleOption(proposal, answer, option));
                    keepFocusOnCard();
                  }}
                >
                  <span className={`checkpoint-choice-indicator checkpoint-choice-indicator--${indicator}`} aria-hidden="true" />
                  <span className="checkpoint-choice-body">
                    <span className="checkpoint-choice-title">{option}</span>
                  </span>
                  {suggestedHere && <span className="checkpoint-choice-suggested">Suggested</span>}
                </button>
              );
            })}
          </div>
          <div className="checkpoint-clarification">
            <label className="checkpoint-clarification-label" htmlFor={`${groupId}-other`}>Other</label>
            <textarea
              id={`${groupId}-other`}
              className="text-followup-input checkpoint-clarification-input"
              value={answer.text}
              maxLength={DECISION_TEXT_MAX_CHARS}
              placeholder="Type a different answer or add a note for Basil."
              rows={3}
              disabled={busy}
              onChange={event => onAnswerChange({ ...answer, text: event.target.value })}
            />
          </div>
        </div>
      )}
      {editable && textOnly && (
        <textarea
          className="text-followup-input checkpoint-clarification-input"
          aria-labelledby={`${groupId}-prompt`}
          value={answer.text}
          maxLength={DECISION_TEXT_MAX_CHARS}
          rows={3}
          disabled={busy}
          onChange={event => onAnswerChange({ selected: [], text: event.target.value })}
        />
      )}
      {!editable && item.decision && (
        <p className="decision-card__answer">{state === 'submitted' ? 'You sent' : 'Your answer'}: {answerLine(item.decision.answer)}</p>
      )}

      <DecisionActions className="decision-card__actions">
        {editable && (
          <DecisionButton
            tone="deny"
            icon={<DismissCircleIcon />}
            label="Dismiss"
            title="dismiss this decision without answering it: the checklist item is dropped and Basil is told"
            lead
            disabled={busy}
            onClick={onDismiss}
          />
        )}
        {(state === 'undecided' || state === 'replaced') && (
          <>
            <DecisionButton
              tone="neutral"
              icon={<SkipCircleIcon />}
              label={skipped ? 'Stop skipping' : 'Skip for now'}
              title={skipped ? 'put this decision back among the ones to answer' : 'set this decision aside for now'}
              pressed={skipped}
              onClick={onToggleSkipped}
            />
            <DecisionButton
              tone="approve"
              icon={<ApproveCircleIcon />}
              label="Stage answer"
              title="keep this answer to send later together with the other staged answers (Command-Return)"
              disabled={busy || !complete}
              onClick={onStage}
            />
            <DecisionButton
              tone="primary"
              icon={<ContinueCircleIcon />}
              label="Submit now"
              title="send this answer to Basil now"
              disabled={busy || !complete || !canSubmit}
              onClick={onSubmitNow}
            />
          </>
        )}
        {state === 'staged' && (
          <>
            <DecisionButton
              tone="deny"
              icon={<DenyCircleIcon />}
              label="Remove staged answer"
              title="discard the staged answer and answer again"
              disabled={busy}
              onClick={onUnstage}
            />
            {changed && (
              <DecisionButton
                tone="approve"
                icon={<ApproveCircleIcon />}
                label="Update staged answer"
                title="replace the staged answer with the one shown (Command-Return)"
                disabled={busy || !complete}
                onClick={onStage}
              />
            )}
            <DecisionButton
              tone="primary"
              icon={<ContinueCircleIcon />}
              label="Submit now"
              title="send this answer to Basil now"
              disabled={busy || changed || !canSubmit}
              onClick={onSubmitNow}
            />
          </>
        )}
        {state === 'closed' && item.status === 'dropped' && (
          <DecisionButton
            tone="neutral"
            icon={<RetryCircleIcon />}
            label="Ask me again"
            title="bring this decision back so it can be answered"
            disabled={busy}
            onClick={onRestore}
          />
        )}
        {state === 'submitted' && (
          <DecisionButton
            tone="neutral"
            icon={<RetryCircleIcon />}
            label="Return to staged"
            title="take the answer back from Basil and keep it staged"
            disabled={busy}
            onClick={onReturnToStaged}
          />
        )}
      </DecisionActions>
    </li>
  );
}
