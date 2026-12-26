import { useState } from 'react';
import { reviewGraphEdge } from '@shared/graph/entityGraphApi';
import type { ConstellationEdge, ConstellationNode } from './constellationScene';
import { UnlinkIcon } from './ConstellationActionIcons';
import ConstellationNodeRemoval from './ConstellationNodeRemoval';
import { nodeRemovalKind, type NodeRemovedHandler } from './nodeRemoval';
import './constellation-inspector-actions.css';

export interface NeighborDataControlsProps {
  neighbor: ConstellationNode;
  edge: ConstellationEdge;
  /** The link was removed, so the host reloads its data. */
  onLinkRemoved: () => void;
  onRemoved: NodeRemovedHandler;
}

/** How many controls a row draws for this link, so the row can keep room for them while it is hovered. */
export function neighborControlCount(neighbor: ConstellationNode, edge: ConstellationEdge): number {
  return (edge.recordBacked ? 0 : 1) + (nodeRemovalKind(neighbor) === 'record' ? 1 : 0);
}

/** The data controls on one row of the inspector's list of linked items. They are small icons that appear only while the row is hovered or focused, and take no room otherwise. A link that is the record's own relationship, such as a checklist item to the task that owns it, has no Remove link, because only deleting the record ends it. Any other link can be removed, and Basil will not add it again. A mirrored record can also be deleted from its row. */
export default function NeighborDataControls({ neighbor, edge, onLinkRemoved, onRemoved }: NeighborDataControlsProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canRemoveLink = !edge.recordBacked;
  const canDeleteRecord = nodeRemovalKind(neighbor) === 'record';
  if (!canRemoveLink && !canDeleteRecord) return null;

  const removeLink = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await reviewGraphEdge(edge.id, 'dismiss');
      onLinkRemoved();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not remove this link.');
      setBusy(false);
    }
  };

  return (
    <div className="constellation-inspector__row-tools">
      {canRemoveLink && (
        <button
          type="button"
          className="constellation-inspector__row-btn"
          disabled={busy}
          data-capability="remove_link"
          data-tooltip-instant=""
          title="Remove this link. Basil will not add it again, and you can link the items again yourself."
          aria-label={`Remove the link to ${neighbor.displayName}`}
          onClick={() => void removeLink()}
        >
          <UnlinkIcon />
        </button>
      )}
      {canDeleteRecord && <ConstellationNodeRemoval node={neighbor} variant="row" controls="delete" onRemoved={onRemoved} />}
      {error && <p className="shared-graph-error" role="alert">{error}</p>}
    </div>
  );
}
