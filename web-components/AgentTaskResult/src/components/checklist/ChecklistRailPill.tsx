import CollapsiblePresence from '@shared/disclosure/CollapsiblePresence';
import TickingValue from '@shared/motion/TickingValue';
import { useChecklist, useChecklistCounts } from '../../store/checklistStore';
import { openChecklistWindow } from '../../store/checklistViewStore';
import { checklistCounterLabel, checklistPillTone } from './checklistPresentation';

interface Props {
  rootTaskId: string;
}

/**
 * The checklist counter at the top of the run rail, above the first turn. It has a fixed height, so a chain with dozens of turns never pushes it out of view, and it appears only once the chain has items. Pressing it opens the checklist window; the short list lives in the Run overview. The pill eases open when the chain gets its first item, the badge of waiting decisions eases open and closed as decisions come and go, and each figure ticks over when it changes, so the rail never silently changes under the reader.
 */
export default function ChecklistRailPill({ rootTaskId }: Props) {
  useChecklist(rootTaskId);
  const counts = useChecklistCounts(rootTaskId);
  const label = checklistCounterLabel(counts);

  return (
    <CollapsiblePresence visible={counts.total > 0} className="agent-run-rail-checklist-region">
      <div className="agent-run-rail-checklist">
        <button
          type="button"
          className={`agent-run-rail-checklist-pill is-${checklistPillTone(counts)}`}
          aria-label={`${label}. Open the checklist`}
          data-tooltip={label}
          data-tooltip-placement="left"
          onClick={() => openChecklistWindow(rootTaskId)}
        >
          <span className="agent-run-rail-checklist-pill__count">
            <TickingValue value={counts.done} className="agent-run-rail-checklist-pill__part" />
            <TickingValue value={counts.total} className="agent-run-rail-checklist-pill__part">/{counts.total}</TickingValue>
          </span>
          <CollapsiblePresence visible={counts.decisionsOpen > 0} className="agent-run-rail-checklist-pill__decisions-region">
            <TickingValue value={counts.decisionsOpen} className="agent-run-rail-checklist-pill__decisions" ariaHidden />
          </CollapsiblePresence>
        </button>
      </div>
    </CollapsiblePresence>
  );
}
