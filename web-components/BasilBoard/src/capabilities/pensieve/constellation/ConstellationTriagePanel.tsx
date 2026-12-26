import GraphEntityReplyPanel from '../GraphEntityReplyPanel';
import { isEmptyDraft, useReplyDraft } from '../replyDrafts';
import { isReplyableEntityType } from '../graphEntityReplyApi';
import { formatEntityType } from '../pensieveFormat';
import ReplyLatestResult from './ReplyLatestResult';
import './constellation-actions.css';

/** An item that was waiting on the user when triage began. The list is a snapshot, so answering an item does not remove it from under the user's feet. */
export interface ConstellationTriageItem {
  id: string;
  displayName: string;
  entityType: string;
}

export interface ConstellationTriagePanelProps {
  items: readonly ConstellationTriageItem[];
  /** "decisions" walks only items with an open decision; "all" walks everything waiting on the user. */
  scope: 'decisions' | 'all';
  index: number;
  onPrevious: () => void;
  onNext: () => void;
  onEnd: () => void;
  /** How many drafts are kept across the whole view, and what sends them. Moving between items keeps every draft. */
  draftCount: number;
  sendingDrafts: boolean;
  onSendDrafts: () => void;
  /** "overlay" floats over the map's corner. "dock" sits in the page flow under a list. */
  variant?: 'overlay' | 'dock';
}

export default function ConstellationTriagePanel({ items, scope, index, onPrevious, onNext, onEnd, draftCount, sendingDrafts, onSendDrafts, variant = 'overlay' }: ConstellationTriagePanelProps) {
  const item = items[index];
  const itemDraft = useReplyDraft(item?.id ?? '');
  if (!item) return null;
  const isLast = index >= items.length - 1;

  return (
    <section className={`constellation-triage${variant === 'dock' ? ' constellation-triage--dock' : ''}`} role="region" aria-label="Triage waiting items">
      <header className="constellation-triage__header">
        <span className="constellation-triage__progress">{scope === 'decisions' ? 'Open decisions' : 'Waiting on you'}: {index + 1} of {items.length}</span>
        <button type="button" className="shared-graph-btn" onClick={onEnd}>
          Done
        </button>
      </header>
      <div className="constellation-triage__item">
        <span className="constellation-triage__name">{item.displayName}</span>
        <span className="constellation-triage__type">{formatEntityType(item.entityType)}</span>
      </div>
      {isReplyableEntityType(item.entityType) && <ReplyLatestResult entityId={item.id} />}
      {isReplyableEntityType(item.entityType) ? (
        <GraphEntityReplyPanel
          entityId={item.id}
          compact
          hideKeptNotice
          onSent={() => { if (!isLast) onNext(); }}
          onStaged={() => { if (!isLast) onNext(); }}
        />
      ) : (
        <p className="constellation-triage__note">Open this item from the inspector to deal with it.</p>
      )}
      {itemDraft && (!isEmptyDraft(itemDraft) || itemDraft.staged) && (
        <p className="constellation-triage__note" role="status">
          {itemDraft.staged ? 'Staged on this item.' : 'Draft kept for this item.'} Next keeps it.
        </p>
      )}
      <footer className="constellation-triage__nav">
        <button type="button" className="shared-graph-btn" disabled={index === 0} onClick={onPrevious}>
          Previous
        </button>
        <button type="button" className="shared-graph-btn" disabled={isLast} onClick={onNext}>
          Next
        </button>
        {draftCount > 0 && (
          <button
            type="button"
            className="pensieve-btn pensieve-btn--active constellation-triage__send-all"
            disabled={sendingDrafts}
            onClick={onSendDrafts}
          >
            {sendingDrafts ? 'Sending...' : `Send ${draftCount} ${draftCount === 1 ? 'draft' : 'drafts'}`}
          </button>
        )}
      </footer>
    </section>
  );
}
