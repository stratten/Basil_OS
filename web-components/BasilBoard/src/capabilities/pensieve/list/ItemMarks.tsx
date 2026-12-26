import type { CSSProperties } from 'react';
import type { GraphViewNode, GraphViewNodeLink } from '../pensieveApi';
import { EntityTypeSwatch, NodeStateSwatch } from '../constellation/ConstellationHeaderParts';
import { isFinishedWorkState } from '../constellation/constellationNodeModel';
import { BUILTIN_ENTITY_TYPE_COLORS } from '../constellation/constellationTypePalette';
import type { ResolvedNodeRenderStyle } from '../constellation/constellationTypes';
import './pensieve-list-parity.css';

/** The state fields the map's marks read, from a list item's snake_case fields. */
export function stateFieldsOf(node: GraphViewNode) {
  return {
    entityType: node.entity_type,
    waitingOnUser: node.waiting_on_user,
    decisionPending: Boolean(node.decision_pending),
    decisionStaged: Boolean(node.decision_staged),
    pendingAgentAction: Boolean(node.pending_agent_action),
    paused: Boolean(node.paused),
    unread: Boolean(node.unread),
    workState: node.work_state,
  };
}

/** The keys that name an item type: the built-in types plus every type the result defines. A group whose id is one of these is a group of that type. */
export function entityTypeKeySet(definitions: ReadonlyArray<{ type_key: string }> | undefined): ReadonlySet<string> {
  return new Set([...Object.keys(BUILTIN_ENTITY_TYPE_COLORS), ...(definitions ?? []).map((definition) => definition.type_key)]);
}

/** An item's type shape and color, wearing the same running, open-decision, sent, waiting and staged marks it has on the map. A finished item is faded the way the map fades it. */
export function ListItemMark({ node }: { node: GraphViewNode }) {
  return (
    <span className={`pensieve-item-mark${isFinishedWorkState(node.work_state) ? ' is-finished' : ''}`}>
      <NodeStateSwatch node={stateFieldsOf(node)} />
    </span>
  );
}

/** The same mark, smaller, for an item a row links to. Hidden from assistive technology because the chip already says the type in its title. */
export function LinkItemMark({ link }: { link: GraphViewNodeLink }) {
  return (
    <span
      className={`pensieve-item-mark pensieve-item-mark--link${isFinishedWorkState(link.work_state) ? ' is-finished' : ''}`}
      aria-hidden="true"
    >
      <NodeStateSwatch
        node={{
          entityType: link.entity_type,
          waitingOnUser: Boolean(link.waiting_on_user),
          decisionPending: false,
          decisionStaged: false,
          pendingAgentAction: false,
          workState: link.work_state ?? null,
        }}
      />
    </span>
  );
}

/** A dot in the color a view highlight rule gave an item, with the rule's name as its label. Nothing when no rule matched. */
export function RuleDot({ style }: { style: ResolvedNodeRenderStyle | undefined }) {
  if (!style || (style.color === null && style.matchedRuleLabels.length === 0)) return null;
  const label = style.matchedRuleLabels.join(', ');
  return (
    <span
      className={`constellation-legend__dot constellation-legend__dot--rule-${style.color ?? 'primary'}${style.glow !== 'none' ? ' is-glowing' : ''}`}
      title={label || undefined}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    />
  );
}

const FINISHED_GROUPS: ReadonlySet<string> = new Set(['done', 'canceled', 'archived']);
const GROUP_SHAPE_STYLE = { '--legend-swatch': 'var(--text-secondary)' } as CSSProperties;

function GroupStateMark({ ring }: { ring: 'running' | 'decision' | null }) {
  return (
    <span className={`constellation-state-swatch${ring ? ` constellation-state-swatch--${ring}` : ''}`} aria-hidden="true">
      <span className="constellation-legend__shape constellation-legend__shape--orb" style={GROUP_SHAPE_STYLE} />
    </span>
  );
}

/** The mark in front of a group's title: the type's shape and color when the groups are item types, and the map's running ring, open-decision ring or faded finished dot when the groups are work states. Nothing for any other grouping. */
export function GroupMark({ groupId, entityTypeKeys }: { groupId: string; entityTypeKeys: ReadonlySet<string> }) {
  if (entityTypeKeys.has(groupId)) return <span className="pensieve-item-mark"><EntityTypeSwatch entityType={groupId} /></span>;
  if (groupId === 'in_progress') return <span className="pensieve-item-mark"><GroupStateMark ring="running" /></span>;
  if (groupId === 'waiting_user') return <span className="pensieve-item-mark"><GroupStateMark ring="decision" /></span>;
  if (FINISHED_GROUPS.has(groupId)) return <span className="pensieve-item-mark is-finished"><GroupStateMark ring={null} /></span>;
  return null;
}
