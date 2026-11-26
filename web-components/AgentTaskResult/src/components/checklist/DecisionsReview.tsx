import { useEffect, useRef, type KeyboardEvent } from 'react';
import DisclosureSection from '@shared/disclosure/DisclosureSection';
import { BackCircleIcon } from '@shared/windowChrome/CircleControlIcons';
import { DecisionActions, DecisionButton } from '../interaction/DecisionButton';
import { answerLine, type DecisionItem } from './decisionPresentation';

interface Props {
  /** The staged decisions, in the order they will be sent. */
  items: readonly DecisionItem[];
  /** Goes to one decision's card so its answer can be changed. */
  onChange: (itemId: string) => void;
  /** Sends every staged answer. Absent when nothing can receive them or a send is already under way, which also turns the shortcut off. */
  onSubmit?: () => void;
  /** True when the reader just staged the last answer or came back to this list, so focus moves here and Command-Return works without reaching for the mouse. */
  focusOnArrival: boolean;
  /** Called once focus has moved, so a later redraw does not take focus again. */
  onArrived: () => void;
}

/** What one-at-a-time view shows once every open decision has a staged answer, in place of the last card: each decision as a collapsed row with its answer, so the reader can see what would go to Basil, open a row for the question and the full answer, or go back to a card to change it. The Submit bar below sends them all. */
export default function DecisionsReview({ items, onChange, onSubmit, focusOnArrival, onArrived }: Props) {
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusOnArrival) return;
    rootRef.current?.focus({ preventScroll: true });
    onArrived();
  }, [focusOnArrival, onArrived]);

  /** Command-Return sends every staged answer, the same shortcut that staged the last one. */
  function submitFromKeyboard(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing || !onSubmit) return;
    event.preventDefault();
    onSubmit();
  }

  return (
    <section className="decisions-review" aria-label="Staged answers" data-flip-key="review" tabIndex={-1} ref={rootRef} onKeyDown={submitFromKeyboard}>
      <p className="decisions-review__heading" role="status">
        {items.length === 1 ? 'Your answer is staged. This is what will be sent to Basil:' : `All ${items.length} answers are staged. This is what will be sent to Basil:`}
      </p>
      {onSubmit && <p className="decisions-review__hint">Press Command-Return to send {items.length === 1 ? 'it' : 'them'}.</p>}
      <ul className="decisions-review__list">
        {items.map(item => (
          <li key={item.id} className="decisions-review__row">
            <DisclosureSection
              className="decisions-review__disclosure"
              summaryClassName="decisions-review__summary"
              bodyClassName="decisions-review__detail"
              summaryWrapped={false}
              summary={
                <>
                  <span className="decisions-review__title">{item.title}</span>
                  <span className="decisions-review__answer">{answerLine(item.decision?.answer ?? { selected: [], text: '' })}</span>
                </>
              }
            >
              <p className="decisions-review__prompt">{item.proposal.prompt}</p>
              <p className="decisions-review__full-answer">Your answer: {answerLine(item.decision?.answer ?? { selected: [], text: '' })}</p>
              <DecisionActions>
                <DecisionButton
                  tone="neutral"
                  icon={<BackCircleIcon />}
                  label={`Change the answer to ${item.title}`}
                  title="go back to this decision to change its staged answer"
                  onClick={() => onChange(item.id)}
                />
              </DecisionActions>
            </DisclosureSection>
          </li>
        ))}
      </ul>
    </section>
  );
}
