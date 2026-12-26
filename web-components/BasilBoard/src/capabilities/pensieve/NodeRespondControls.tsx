import { useState } from 'react';
import IconButton from '@shared/controls/IconButton';
import { acceptTodoCandidate, cancelTodoItem, completeTodoItem, dismissTodoCandidate, reopenTodoItem } from '../../services/api';
import { ReplyIcon } from './constellation/ConstellationActionIcons';
import type { EntityDetails } from './entityDetailsApi';
import { saveRecordField, sendRecordRequest } from './recordEditAdapters';
import { resolveEditTarget } from './resolveEditTarget';
import './constellation/constellation-inspector-actions.css';

export type RespondActionKey = 'dismiss' | 'ask_again' | 'offer_todo' | 'accept' | 'complete' | 'reopen' | 'cancel';

export interface RespondAction {
  key: RespondActionKey;
  label: string;
  title: string;
  /** The capability key in `capabilityRegistry.ts` this button stands for. */
  capability: 'dismiss' | 'ask_again' | 'offer_todo' | 'respond';
}

const TERMINAL_TODO_STATUSES: readonly string[] = ['completed', 'dismissed', 'canceled'];

/** The status actions a type offers for the status it is in. These are the same buttons, under the same conditions, as the checklist card and the To-Do pane. */
export function respondActionsFor(entityType: string, status: string | null): RespondAction[] {
  if (!status) return [];
  if (entityType === 'checklist_item') {
    if (status === 'waiting_user') {
      return [
        { key: 'offer_todo', label: 'Offer as To-Do', title: 'Offer this item in your To-Dos', capability: 'offer_todo' },
        { key: 'dismiss', label: 'Dismiss', title: 'Dismiss this decision without answering it: the item is dropped and Basil is told', capability: 'dismiss' },
      ];
    }
    if (status === 'dropped') {
      return [{ key: 'ask_again', label: 'Ask me again', title: 'Put this item back among the decisions that need an answer', capability: 'ask_again' }];
    }
    return [];
  }
  if (entityType === 'todo') {
    const actions: RespondAction[] = [];
    if (status === 'candidate') {
      actions.push({ key: 'accept', label: 'Accept', title: 'Keep this suggested To-Do', capability: 'respond' });
      actions.push({ key: 'dismiss', label: 'Dismiss', title: 'Dismiss this suggested To-Do', capability: 'respond' });
    }
    if (status === 'open' || status === 'in_progress' || status === 'ready_for_review') {
      actions.push({ key: 'complete', label: 'Mark complete', title: 'Mark this To-Do complete', capability: 'respond' });
    }
    if (TERMINAL_TODO_STATUSES.includes(status)) {
      actions.push({ key: 'reopen', label: 'Reopen', title: 'Put this To-Do back to open', capability: 'respond' });
    }
    if (status === 'open' || status === 'in_progress') {
      actions.push({ key: 'cancel', label: 'Cancel', title: 'Cancel this To-Do', capability: 'respond' });
    }
    return actions;
  }
  return [];
}

export interface NodeRespondControlsProps {
  node: { id: string; entityType: string };
  details: EntityDetails | null;
  replyOpen?: boolean;
  /** Present in the inspector, where the reply box opens under the buttons. Absent in the right-click menu, which always shows the reply box. */
  onToggleReply?: () => void;
  /** Something changed on the record, so the host reloads its data. */
  onChanged: () => void;
  /** `section` (default) is a bordered block of its own, as the right-click menu shows it. `inline` renders only the right-aligned button group, meant to sit in the same row as the graph tools, where the inspector puts it. */
  layout?: 'section' | 'inline';
}

function statusOf(details: EntityDetails | null): string | null {
  const field = details?.fields.find((entry) => entry.key === 'status');
  return field && typeof field.value === 'string' ? field.value : null;
}

/** The "Respond" group: the things the owner does to move an item along, kept apart from the linking tools and from the data controls. */
export default function NodeRespondControls({ node, details, replyOpen = false, onToggleReply, onChanged, layout = 'section' }: NodeRespondControlsProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const actions = respondActionsFor(node.entityType, statusOf(details));

  if (!onToggleReply && actions.length === 0) return null;

  const perform = async (action: RespondAction) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const target = await resolveEditTarget(node.id);
      const { record } = target;
      if (node.entityType === 'checklist_item') {
        if (action.key === 'offer_todo') {
          if (!record.root_task_id || !record.source_record_id) throw new Error('This item has no task to offer it through.');
          await sendRecordRequest(
            `/api/v1/agent-tasks/${encodeURIComponent(record.root_task_id)}/checklist/items/${encodeURIComponent(record.source_record_id)}/todo`,
            { method: 'POST', body: {} },
          );
          setNotice('Offered as a To-Do. Accept it in your To-Dos to keep it.');
        } else {
          await saveRecordField(target, 'status', action.key === 'dismiss' ? 'dropped' : 'waiting_user', {});
        }
      } else if (node.entityType === 'todo') {
        const id = record.source_record_id;
        if (!id || record.revision === null) throw new Error('This To-Do has no revision to act on.');
        if (action.key === 'accept') await acceptTodoCandidate(id, record.revision);
        else if (action.key === 'dismiss') await dismissTodoCandidate(id, record.revision);
        else if (action.key === 'complete') await completeTodoItem(id, record.revision);
        else if (action.key === 'reopen') await reopenTodoItem(id, record.revision);
        else await cancelTodoItem(id, record.revision);
      }
      onChanged();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'That could not be done.');
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const buttons = (
    <>
      {onToggleReply && (
        <IconButton
          ariaLabel="Reply or follow up"
          tooltip="Reply or follow up"
          active={replyOpen}
          aria-expanded={replyOpen}
          data-capability="respond"
          onClick={onToggleReply}
        >
          <ReplyIcon />
        </IconButton>
      )}
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          className="shared-graph-btn"
          disabled={busy}
          title={action.title}
          data-capability={action.capability}
          onClick={() => void perform(action)}
        >
          {action.label}
        </button>
      ))}
    </>
  );
  const messages = (
    <>
      {notice && <p className="constellation-inspector__details-status constellation-inspector__respond-message" role="status">{notice}</p>}
      {error && <p className="shared-graph-error constellation-inspector__respond-message" role="alert">{error}</p>}
    </>
  );

  if (layout === 'inline') {
    return (
      <>
        <div className="constellation-inspector__respond-group" aria-label="Respond" data-capability-group="respond">
          <span className="constellation-inspector__tools-divider" aria-hidden="true" />
          {buttons}
        </div>
        {messages}
      </>
    );
  }

  return (
    <div className="constellation-inspector__section constellation-inspector__respond" aria-label="Respond" data-capability-group="respond">
      <div className="constellation-inspector__actions">{buttons}</div>
      {notice && <p className="constellation-inspector__details-status" role="status">{notice}</p>}
      {error && <p className="shared-graph-error" role="alert">{error}</p>}
    </div>
  );
}
