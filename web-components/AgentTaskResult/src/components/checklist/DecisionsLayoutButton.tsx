import type { ChecklistItem } from '../../services/checklistApi';
import { OneAtATimeCircleIcon, WorkLogCircleIcon } from '@shared/windowChrome/CircleControlIcons';
import { setDecisionsLayout } from '../../store/checklistViewStore';
import { DecisionButton } from '../interaction/DecisionButton';
import { useDecisionNavigation } from './useDecisionNavigation';

/** The one button that switches to the view not on screen: one at a time while the list is showing, the list while one card is showing. It appears only when there is more than one decision. */
export default function DecisionsLayoutButton({ items }: { items: readonly ChecklistItem[] }) {
  const { layout, canChooseLayout } = useDecisionNavigation(items);
  if (!canChooseLayout) return null;
  return layout === 'list' ? (
    <DecisionButton
      tone="neutral"
      icon={<OneAtATimeCircleIcon />}
      label="Show decisions one at a time"
      title="see one decision at a time, moving to the next after each answer"
      onClick={() => setDecisionsLayout('single')}
    />
  ) : (
    <DecisionButton
      tone="neutral"
      icon={<WorkLogCircleIcon />}
      label="Show decisions as a list"
      title="see every decision at once"
      onClick={() => setDecisionsLayout('list')}
    />
  );
}
