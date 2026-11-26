import { DecisionActions, DecisionButton } from '../interaction/DecisionButton';
import { ContinueCircleIcon } from '@shared/windowChrome/CircleControlIcons';

interface Props {
  stagedCount: number;
  busy: boolean;
  canSubmit: boolean;
  onSubmit: () => void;
}

/** Stays at the foot of the Decisions panel while answers are staged, so several decisions go to Basil together in one message. */
export default function SubmitStagedBar({ stagedCount, busy, canSubmit, onSubmit }: Props) {
  if (stagedCount === 0) return null;
  return (
    <div className="decision-submit-bar" role="region" aria-label="Staged decisions">
      <span className="decision-submit-bar__count">{stagedCount} staged</span>
      {!canSubmit && <span className="decision-submit-bar__hint">Basil cannot take decisions right now.</span>}
      <DecisionActions className="decision-submit-bar__actions">
        <DecisionButton
          tone="primary"
          icon={<ContinueCircleIcon />}
          label={busy ? 'Sending...' : `Submit ${stagedCount === 1 ? 'staged answer' : `${stagedCount} staged answers`}`}
          title="send every staged answer to Basil together"
          disabled={busy || !canSubmit}
          onClick={onSubmit}
        />
      </DecisionActions>
    </div>
  );
}
