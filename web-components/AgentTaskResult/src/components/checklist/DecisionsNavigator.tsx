import type { ChecklistItem } from '../../services/checklistApi';
import { BackCircleIcon, ContinueCircleIcon } from '@shared/windowChrome/CircleControlIcons';
import { DecisionActions, DecisionButton } from '../interaction/DecisionButton';
import { useDecisionNavigation } from './useDecisionNavigation';

/** The way through the decisions one at a time: back, where the reader is, and forward. It shows nothing in list view. */
export default function DecisionsNavigator({ items }: { items: readonly ChecklistItem[] }) {
  const { position } = useDecisionNavigation(items);
  if (!position) return null;
  return (
    <DecisionActions className="decisions-navigator">
      <DecisionButton
        tone="neutral"
        icon={<BackCircleIcon />}
        label="Previous decision"
        title="go back to the decision before this one"
        disabled={!position.onPrevious}
        onClick={position.onPrevious}
      />
      <span className="decisions-navigator__position" role="status">{position.index + 1} of {position.total}</span>
      <DecisionButton
        tone="neutral"
        icon={<ContinueCircleIcon />}
        label="Next decision"
        title="go to the next decision without answering this one"
        disabled={!position.onNext}
        onClick={position.onNext}
      />
    </DecisionActions>
  );
}
