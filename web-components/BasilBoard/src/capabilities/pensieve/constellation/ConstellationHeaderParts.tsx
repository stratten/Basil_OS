import type { CSSProperties } from 'react';
import { nodeStateRing, taskAwaitsUser } from './constellationNodeModel';
import type { ConstellationNode } from './constellationTypes';
import { entityTypeColor, entityTypeKeyForm } from './constellationTypePalette';

/** The small shape in the item type's color that the legend uses, so a type reads the same in the inspector and in the right-click menu. */
export function EntityTypeSwatch({ entityType }: { entityType: string }) {
  return (
    <span
      className={`constellation-legend__shape constellation-legend__shape--${entityTypeKeyForm(entityType)} constellation-inspector__type-swatch`}
      style={{ '--legend-swatch': entityTypeColor(entityType) } as CSSProperties}
      aria-hidden="true"
    />
  );
}

const STATE_RING_LABELS = {
  running: 'Running now',
  paused: 'Paused',
  sent: 'Sent, awaiting the agent',
  staged: 'Open decision with a staged answer, not yet sent',
  decision: 'Open decision for you',
} as const;

/** An item's type swatch wearing the same state marks it has on the map: the running, sent, staged-answer (green) or open-decision (amber) ring, the yellow core of a task waiting on you, the green dot for a staged answer, and the blue dot for an update not yet viewed. Used by lists beside the map so a row and its node always agree. */
export function NodeStateSwatch({ node }: { node: Pick<ConstellationNode, 'entityType' | 'waitingOnUser' | 'decisionPending' | 'decisionStaged' | 'pendingAgentAction' | 'workState'> & { paused?: boolean; unread?: boolean } }) {
  const ring = nodeStateRing(node);
  const staged = Boolean(node.decisionStaged);
  const awaitsUser = taskAwaitsUser(node);
  const unread = Boolean(node.unread);
  const label = [ring ? STATE_RING_LABELS[ring] : null, awaitsUser ? 'Task waiting on you' : null, staged && ring !== 'staged' ? 'Answer staged' : null, unread ? 'Unread update' : null].filter(Boolean).join(', ');
  if (!ring && !staged && !awaitsUser && !unread) return <EntityTypeSwatch entityType={node.entityType} />;
  return (
    <span
      className={`constellation-state-swatch${ring ? ` constellation-state-swatch--${ring}` : ''}`}
      title={label}
      role="img"
      aria-label={label}
    >
      <EntityTypeSwatch entityType={node.entityType} />
      {awaitsUser && <span className="constellation-state-swatch__core" aria-hidden="true" />}
      {staged && <span className="constellation-state-swatch__staged" aria-hidden="true" />}
      {unread && <span className="constellation-state-swatch__unread" aria-hidden="true" />}
    </span>
  );
}

/** The square with an arrow leaving it, for opening an item's own record in a separate window. */
export function OpenInWindowIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 2.5H3.5A1.5 1.5 0 0 0 2 4v8.5A1.5 1.5 0 0 0 3.5 14H12a1.5 1.5 0 0 0 1.5-1.5V10" />
      <path d="M9 2h5v5" />
      <path d="M14 2L7 9" />
    </svg>
  );
}
