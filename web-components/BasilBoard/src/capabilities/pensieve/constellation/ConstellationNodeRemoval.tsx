import { useEffect, useRef, useState } from 'react';
import { iconButtonClassName } from '@shared/controls/IconButton';
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm';
import { fetchRemovalImpactForRecord } from '@shared/graph/entityGraphApi';
import type { ConstellationNode } from './constellationScene';
import {
  archiveRecordNode,
  archiveTaskNode,
  deleteRecordNode,
  deleteTaskNode,
  isArchivableRecord,
  isTaskNodeRunning,
  nodeRemovalKind,
  recordNounFor,
  removeGraphOnlyNode,
  restoreGraphOnlyNode,
  type NodeRemovedHandler,
} from './nodeRemoval';
import { ArchiveIcon, TrashIcon } from './ConstellationActionIcons';
import './constellation-actions.css';
import './constellation-inspector-actions.css';

export interface ConstellationNodeRemovalProps {
  node: ConstellationNode;
  /** The item is gone, archived, or hidden. `message` says what happened, for the host's notice, and `undo` takes it back when it can be. */
  onRemoved: NodeRemovedHandler;
  /** `text` is the default and draws the labeled buttons (the map menu). `icon` draws compact icon-only buttons with an instant tooltip. `header` draws them the size of the open-in-a-window button, for the inspector's header, where a confirmation takes the full width beneath the name. `row` draws a small icon that shows only while its row is hovered, for the inspector's list of linked items. */
  variant?: 'text' | 'icon' | 'header' | 'row';
  /** `delete` draws only the Delete control, for the neighbor rows of the inspector where Archive and the other controls have no room. */
  controls?: 'all' | 'delete';
}

/** The data controls for an item on the map: Archive and Delete for a task, Archive and Delete for a checklist item, Delete for a To-Do, meeting, or conversation, and Remove from Pensieve for an item that exists only in the graph. */
export default function ConstellationNodeRemoval({ node, onRemoved, variant = 'text', controls = 'all' }: ConstellationNodeRemovalProps) {
  const iconOnly = variant !== 'text';
  const kind = nodeRemovalKind(node);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const impactRequest = useRef(0);

  useEffect(() => {
    impactRequest.current += 1;
    setConfirming(false);
    setBusy(false);
    setError(null);
    setWarnings([]);
  }, [node.id]);

  if (!kind) return null;
  const isTask = kind === 'agent_task';
  const isRecord = kind === 'record';
  const running = isTask && isTaskNodeRunning(node);
  const noun = isTask ? 'task' : isRecord ? recordNounFor(node.entityType) : 'item';
  const canArchiveRecord = isRecord && isArchivableRecord(node.entityType) && controls === 'all';
  const archived = node.workState === 'archived';

  const run = async (action: () => Promise<void>, message: string, fallback: string, undo?: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      onRemoved(node, message, undo);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : fallback);
      setConfirming(false);
      setBusy(false);
    }
  };

  const beginDelete = () => {
    const request = impactRequest.current + 1;
    impactRequest.current = request;
    setWarnings([]);
    setConfirming(true);
    if (isRecord && node.sourceRecordId) {
      // The warnings only add words to the question. A failed lookup leaves the bare question, and nothing is blocked.
      void fetchRemovalImpactForRecord(node.entityType, node.sourceRecordId)
        .then(impact => { if (impactRequest.current === request) setWarnings(impact.warnings.map(warning => warning.text)); })
        .catch(() => undefined);
    }
  };

  const buttonClass = (danger: boolean) => {
    if (!iconOnly) return `shared-graph-btn${danger ? ' shared-graph-btn--danger' : ''}`;
    if (variant === 'row') return `constellation-inspector__row-btn${danger ? ' constellation-inspector__row-btn--danger' : ''}`;
    return iconButtonClassName({ size: variant === 'header' ? 'sm' : 'md', danger });
  };
  const wrapperClass = `constellation-removal constellation-removal--${variant}`;

  if (kind === 'graph_entity') {
    return (
      <div className={wrapperClass}>
        <button
          type="button"
          className={buttonClass(true)}
          disabled={busy}
          aria-label={iconOnly ? 'Remove from Pensieve' : undefined}
          data-capability="remove_from_pensieve"
          data-tooltip-instant={iconOnly ? '' : undefined}
          title="Remove from Pensieve: hide this item and its links. Nothing is deleted, Basil will not bring it back, and you can restore it from Settings."
          onClick={() => void run(
            () => removeGraphOnlyNode(node),
            `Removed "${node.displayName}" from Pensieve.`,
            'Could not remove this item.',
            () => restoreGraphOnlyNode(node),
          )}
        >
          {iconOnly ? <TrashIcon /> : 'Remove from Pensieve'}
        </button>
        {error && <p className="shared-graph-error constellation-removal__error" role="alert">{error}</p>}
      </div>
    );
  }

  const baseQuestion = isTask
    ? (running ? 'Delete this task? It is still running and will be stopped.' : 'Delete this task and its follow-ups?')
    : `Delete this ${noun} for good?`;
  const confirmLabel = [baseQuestion, ...warnings].join(' ');
  const deleteName = isTask ? 'Delete task' : `Delete ${noun}`;

  return (
    <div className={wrapperClass}>
      {confirming ? (
        <InlineDeleteConfirm
          className="constellation-removal__confirm"
          layout={controls === 'delete' || variant === 'header' ? 'stacked' : 'inline'}
          label={confirmLabel}
          ariaLabel={deleteName}
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void run(
            () => (isTask ? deleteTaskNode(node) : deleteRecordNode(node)),
            `Deleted "${node.displayName}".`,
            `Could not delete this ${noun}.`,
          )}
        />
      ) : (
        <>
          {isTask && !archived && controls === 'all' && (
            <button
              type="button"
              className={buttonClass(false)}
              disabled={busy || running}
              aria-label={iconOnly ? 'Archive task' : undefined}
              data-capability="archive"
              data-tooltip-instant={iconOnly ? '' : undefined}
              title={running ? 'Stop the task before archiving it.' : 'Archive this task and its follow-ups. Show archived brings it back onto the map.'}
              onClick={() => void run(() => archiveTaskNode(node), `Archived "${node.displayName}".`, 'Could not archive this task.')}
            >
              {iconOnly ? <ArchiveIcon /> : 'Archive task'}
            </button>
          )}
          {canArchiveRecord && (
            <button
              type="button"
              className={buttonClass(false)}
              disabled={busy}
              aria-label={iconOnly ? (archived ? 'Restore item' : 'Archive item') : undefined}
              data-capability="archive"
              data-tooltip-instant={iconOnly ? '' : undefined}
              title={archived ? 'Bring this item back onto the checklist' : 'Put this item away without deleting it. Basil leaves an archived item alone.'}
              onClick={() => void run(
                () => archiveRecordNode(node, !archived),
                archived ? `Restored "${node.displayName}".` : `Archived "${node.displayName}".`,
                archived ? 'Could not restore this item.' : 'Could not archive this item.',
              )}
            >
              {iconOnly ? <ArchiveIcon /> : (archived ? 'Restore item' : 'Archive item')}
            </button>
          )}
          <button
            type="button"
            className={buttonClass(true)}
            disabled={busy}
            aria-label={iconOnly ? deleteName : undefined}
            data-capability="delete_record"
            data-tooltip-instant={iconOnly ? '' : undefined}
            title={
              isTask
                ? 'Delete this task and its follow-ups for good'
                : node.entityType === 'checklist_item'
                  ? 'Delete this item for good. If you only want it out of the way, archive it instead: Basil may add a deleted item again.'
                  : `Delete this ${noun} for good`
            }
            onClick={beginDelete}
          >
            {iconOnly ? <TrashIcon /> : deleteName}
          </button>
        </>
      )}
      {error && <p className="shared-graph-error constellation-removal__error" role="alert">{error}</p>}
    </div>
  );
}
