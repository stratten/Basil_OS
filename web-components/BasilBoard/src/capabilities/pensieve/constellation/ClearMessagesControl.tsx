import { useEffect, useState } from 'react';
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm';
import { clearConversationMessages } from '../recordEditAdapters';
import { resolveEditTarget } from '../resolveEditTarget';
import './constellation-inspector-actions.css';

export interface ClearMessagesControlProps {
  entityId: string;
  /** The messages were cleared, so the host reloads. */
  onCleared: () => void;
}

/** Clear messages for a conversation: it empties the transcript and keeps the conversation, so it asks first. */
export default function ClearMessagesControl({ entityId, onCleared }: ClearMessagesControlProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    setConfirming(false);
    setBusy(false);
    setError(null);
    setDone(false);
  }, [entityId]);

  const clear = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const target = await resolveEditTarget(entityId);
      if (!target.record.source_record_id) throw new Error('This conversation has no record to clear.');
      await clearConversationMessages(target.record.source_record_id);
      setConfirming(false);
      setDone(true);
      onCleared();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not clear the messages.');
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="constellation-removal">
      {confirming ? (
        <InlineDeleteConfirm
          className="constellation-removal__confirm"
          label="Clear every message in this conversation? The conversation stays."
          ariaLabel="Clear messages"
          confirmLabel="Clear"
          busyLabel="Clearing..."
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void clear()}
        />
      ) : (
        <button
          type="button"
          className="shared-graph-btn"
          disabled={busy}
          data-capability="clear_messages"
          title="Clear messages: empty this conversation's transcript and keep the conversation"
          onClick={() => setConfirming(true)}
        >
          Clear messages
        </button>
      )}
      {done && <p className="constellation-inspector__details-status" role="status">Messages cleared.</p>}
      {error && <p className="shared-graph-error constellation-removal__error" role="alert">{error}</p>}
    </div>
  );
}
