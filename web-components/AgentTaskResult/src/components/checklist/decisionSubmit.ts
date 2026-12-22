import type { DecisionSkip } from '../../services/checklistApi';
import type { ChecklistActions } from '../../store/checklistStore';
import { skipReasonText } from './decisionPresentation';

/** The server's reason for a staged decision it left out because the run's model could not take it in this message. */
const OVER_BUDGET = 'over_budget';

export interface DecisionSubmitOutcome {
  /** Items whose decisions Basil has been handed. */
  sent: string[];
  /** Items whose message could not be delivered, so their decisions went back to staged. */
  returned: string[];
  /** Items whose message could not be delivered and could not be returned to staged either. They show a way to return them by hand. */
  stuck: string[];
  /** Items the server declined to submit, such as a proposal Basil replaced in the meantime. */
  skipped: DecisionSkip[];
}

/**
 * Submits staged decisions, then hands each composed message to `deliver`. Submitting marks the decisions as sent first, so a message that cannot be delivered is reverted to staged and nothing is left looking sent that Basil never received.
 */
export async function submitStagedDecisions(
  actions: Pick<ChecklistActions, 'submitDecisions' | 'revertDecisions'>,
  itemIds: string[],
  deliver: (text: string, itemIds: string[]) => Promise<unknown>,
): Promise<DecisionSubmitOutcome> {
  const { messages, skipped } = await actions.submitDecisions(itemIds);
  const outcome: DecisionSubmitOutcome = { sent: [], returned: [], stuck: [], skipped };
  for (const message of messages) {
    try {
      await deliver(message.text, message.item_ids);
      outcome.sent.push(...message.item_ids);
    } catch {
      try {
        await actions.revertDecisions(message.item_ids);
        outcome.returned.push(...message.item_ids);
      } catch {
        outcome.stuck.push(...message.item_ids);
      }
    }
  }
  return outcome;
}

/** One sentence for what a submit did not manage, or null when everything went through. */
export function describeSubmitProblems(outcome: DecisionSubmitOutcome, titleFor: (itemId: string) => string): string | null {
  const parts: string[] = [];
  if (outcome.returned.length > 0) {
    parts.push(`Basil could not take ${outcome.returned.length} decision${outcome.returned.length === 1 ? '' : 's'}, so ${outcome.returned.length === 1 ? 'it is' : 'they are'} staged again. Try submitting once more.`);
  }
  if (outcome.stuck.length > 0) {
    parts.push(`${outcome.stuck.length} decision${outcome.stuck.length === 1 ? '' : 's'} could not be delivered and still show as sent. Use Return to staged on ${outcome.stuck.length === 1 ? 'it' : 'each'}.`);
  }
  // Decisions that did not fit in one message for this run's model stay staged. They are counted together, since the user did nothing wrong and the rest simply goes in the next send.
  const waiting = outcome.skipped.filter(skip => skip.reason === OVER_BUDGET);
  if (waiting.length > 0) {
    const count = `${waiting.length} ${waiting.length === 1 ? 'stays' : 'stay'} staged`;
    parts.push(
      outcome.sent.length > 0
        ? `Sent ${outcome.sent.length} of ${outcome.sent.length + waiting.length}, because that is all this run's model can take in one message. The other ${count}, so submit again once Basil has taken these in.`
        : `${waiting.length === 1 ? 'That decision does' : 'Those decisions do'} not fit in one message for this run's model, so ${waiting.length === 1 ? 'it stays' : 'they stay'} staged. Submit again once Basil has taken the earlier ones in.`,
    );
  }
  for (const skip of outcome.skipped) {
    if (skip.reason !== OVER_BUDGET) parts.push(`"${titleFor(skip.item_id)}" ${skipReasonText(skip.reason)}.`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}
