import { useEffect, useRef, useState } from 'react';
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm';
import { fetchRemovalImpactForRecord } from '@shared/graph/entityGraphApi';
import { ArchiveCircleIcon, BackCircleIcon, DeleteCircleIcon } from '../../../../shared/windowChrome/CircleControlIcons';
import type { ChecklistItem } from '../../services/checklistApi';
import type { ChecklistActions } from '../../store/checklistStore';
import { DecisionButton } from '../interaction/DecisionButton';

interface Props {
  item: ChecklistItem;
  actions: ChecklistActions;
  busy: boolean;
  /** The card's own runner, which marks it busy, reports a failure, and returns whether the work succeeded. */
  run: (work: () => Promise<unknown>) => Promise<boolean>;
}

const DELETE_QUESTION = 'Delete this item for good?';

/** Archive or Restore and Delete for a checklist item. They change the item's record, not what the owner is doing with it, so they are drawn apart from the card's other actions, in its top right corner. Nothing here is blocked by a pending decision: the warning is words on the confirmation. */
export default function ChecklistItemDataControls({ item, actions, busy, run }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const impactRequest = useRef(0);

  useEffect(() => {
    impactRequest.current += 1;
    setConfirming(false);
    setWarnings([]);
  }, [item.id]);

  const beginDelete = () => {
    const request = impactRequest.current + 1;
    impactRequest.current = request;
    setWarnings([]);
    setConfirming(true);
    // The warnings only add words to the question. A failed lookup leaves the bare question, and nothing is blocked.
    void fetchRemovalImpactForRecord('checklist_item', item.id)
      .then(impact => { if (impactRequest.current === request) setWarnings(impact.warnings.map(warning => warning.text)); })
      .catch(() => undefined);
  };

  return (
    <div className="checklist-detail__data-wrap">
      <div className="checklist-detail__data" role="group" aria-label="Data controls">
        <DecisionButton
          tone="neutral"
          icon={item.archived_at ? <BackCircleIcon /> : <ArchiveCircleIcon />}
          label={item.archived_at ? 'Restore' : 'Archive'}
          title={item.archived_at ? 'bring this item back onto the checklist' : 'put this item away without deleting it'}
          disabled={busy}
          onClick={() => void run(() => actions.archiveItem(item.id, !item.archived_at))}
        />
        <DecisionButton
          tone="deny"
          icon={<DeleteCircleIcon />}
          label="Delete"
          title="delete this item for good. Basil may add a deleted item again, so archive it instead if you only want it out of the way"
          disabled={busy}
          onClick={beginDelete}
        />
      </div>
      {confirming && (
        <InlineDeleteConfirm
          className="checklist-detail__delete-confirm"
          layout="stacked"
          label={[DELETE_QUESTION, ...warnings].join(' ')}
          ariaLabel="Delete item"
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void run(() => actions.deleteItem(item.id)).then(succeeded => { if (!succeeded) setConfirming(false); })}
        />
      )}
    </div>
  );
}
