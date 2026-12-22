import { useEffect, useState } from 'react';
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm';
import type { ConstellationNode } from './constellationScene';
import { archiveTaskNode, deleteGraphOnlyNode, deleteTaskNode, isTaskNodeRunning, nodeRemovalKind } from './nodeRemoval';
import { ArchiveIcon, TrashIcon } from './ConstellationActionIcons';
import './constellation-actions.css';
import './constellation-inspector-actions.css';

export interface ConstellationNodeRemovalProps {
  node: ConstellationNode;
  /** The item is gone or archived. `message` says what happened, for the map's notice. */
  onRemoved: (node: ConstellationNode, message: string) => void;
  /** `icon` draws compact icon-only buttons with an instant tooltip (the inspector). `text` is the default and draws the labeled buttons (the map menu). */
  variant?: 'text' | 'icon';
}

/** Archive and Delete for an item on the map, so a stray task can be dealt with where it is found. Nothing is drawn for items that mirror a record kept elsewhere. */
export default function ConstellationNodeRemoval({ node, onRemoved, variant = 'text' }: ConstellationNodeRemovalProps) {
  const iconOnly = variant === 'icon';
  const kind = nodeRemovalKind(node);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setConfirming(false);
    setBusy(false);
    setError(null);
  }, [node.id]);

  if (!kind) return null;
  const isTask = kind === 'agent_task';
  const running = isTask && isTaskNodeRunning(node);
  const noun = isTask ? 'task' : 'item';

  const run = async (action: () => Promise<void>, message: string, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      onRemoved(node, message);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : fallback);
      setConfirming(false);
      setBusy(false);
    }
  };

  const confirmLabel = isTask
    ? (running ? 'Delete this task? It is still running and will be stopped.' : 'Delete this task and its follow-ups?')
    : 'Delete this item and its links?';

  return (
    <div className="constellation-removal">
      {confirming ? (
        <InlineDeleteConfirm
          className="constellation-removal__confirm"
          label={confirmLabel}
          ariaLabel={`Delete ${noun}`}
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void run(
            () => (isTask ? deleteTaskNode(node) : deleteGraphOnlyNode(node)),
            `Deleted "${node.displayName}".`,
            `Could not delete this ${noun}.`,
          )}
        />
      ) : (
        <>
          {isTask && node.workState !== 'archived' && (
            <button
              type="button"
              className={iconOnly ? 'constellation-inspector__icon-btn' : 'shared-graph-btn'}
              disabled={busy || running}
              aria-label={iconOnly ? 'Archive task' : undefined}
              data-tooltip-instant={iconOnly ? '' : undefined}
              title={running ? 'Stop the task before archiving it.' : 'Archive this task and its follow-ups. Show archived brings it back onto the map.'}
              onClick={() => void run(() => archiveTaskNode(node), `Archived "${node.displayName}".`, 'Could not archive this task.')}
            >
              {iconOnly ? <ArchiveIcon /> : 'Archive task'}
            </button>
          )}
          <button
            type="button"
            className={iconOnly ? 'constellation-inspector__icon-btn constellation-inspector__icon-btn--danger' : 'shared-graph-btn shared-graph-btn--danger'}
            disabled={busy}
            aria-label={iconOnly ? (isTask ? 'Delete task' : 'Delete item') : undefined}
            data-tooltip-instant={iconOnly ? '' : undefined}
            title={isTask ? 'Delete this task and its follow-ups for good' : 'Delete this item and its links from the graph'}
            onClick={() => setConfirming(true)}
          >
            {iconOnly ? <TrashIcon /> : (isTask ? 'Delete task' : 'Delete item')}
          </button>
        </>
      )}
      {error && <p className="shared-graph-error constellation-removal__error" role="alert">{error}</p>}
    </div>
  );
}
