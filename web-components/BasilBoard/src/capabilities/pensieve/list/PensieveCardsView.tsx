import { useRef } from 'react';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import type { GraphViewNode, GraphViewResult } from '../pensieveApi';
import { dedupeLinks, formatEntityType, formatGroupLabel, formatWorkState } from '../pensieveFormat';
import { isNavigableTarget } from '../pensieveNavigation';
import { LIST_MAX_LEAVING_COPIES, LIST_MAX_SLIDE_PX } from '../pensieveViews';
import NodeLinksChips, { PendingAgentPill, StagedAnswerPill, type PensieveListViewProps } from './NodeLinksChips';
import { nodeStateSignature, useStateChangeFlash } from './useStateChangeFlash';

const INLINE_LINK_LIMIT_CARD = 3;

interface PensieveCardsViewProps extends PensieveListViewProps {
  groups: GraphViewResult['groups'];
  nodeById: ReadonlyMap<string, GraphViewNode>;
  onOpenNode: (node: GraphViewNode) => void;
}

export default function PensieveCardsView({
  groups,
  nodeById,
  onOpenNode,
  expandedLinksByKey,
  onToggleLinksExpanded,
  onSelectLink,
}: PensieveCardsViewProps) {
  return (
    <div className="pensieve-groups">
      {groups.map((grp) => (
        <PensieveGroupCard
          key={grp.group_id}
          group={grp}
          nodeById={nodeById}
          onOpenNode={onOpenNode}
          expandedLinksByKey={expandedLinksByKey}
          onToggleLinksExpanded={onToggleLinksExpanded}
          onSelectLink={onSelectLink}
        />
      ))}
    </div>
  );
}

interface PensieveGroupCardProps extends PensieveListViewProps {
  group: GraphViewResult['groups'][number];
  nodeById: ReadonlyMap<string, GraphViewNode>;
  onOpenNode: (node: GraphViewNode) => void;
}

/** One group's card. Its items slide, fade in and fade out as agents change them, and briefly tint when their state changes. */
function PensieveGroupCard({
  group: grp,
  nodeById,
  onOpenNode,
  expandedLinksByKey,
  onToggleLinksExpanded,
  onSelectLink,
}: PensieveGroupCardProps) {
  const listRef = useRef<HTMLUListElement | null>(null);
  const nodes = grp.node_ids.flatMap((nid) => nodeById.get(nid) ?? []);
  useListReorderAnimation(listRef, nodes.map((node) => node.id), { maxSlidePx: LIST_MAX_SLIDE_PX, maxLeavingCopies: LIST_MAX_LEAVING_COPIES });
  useStateChangeFlash(listRef, nodes.map((node) => [node.id, nodeStateSignature(node)] as const));

  return (
    <section className="pensieve-group-card">
      <header className="pensieve-group-header">
        <h3 className="pensieve-group-title">{formatGroupLabel(grp.group_id, grp.label)}</h3>
        <span className="pensieve-group-count">
          {grp.open_count} open{grp.done_count > 0 ? ` · ${grp.done_count} done` : ''}
        </span>
      </header>
      <ul ref={listRef} className="pensieve-node-list">
        {nodes.map((node) => {
          const links = dedupeLinks(node.links);
          return (
            <li key={node.id} data-flip-key={node.id} className="pensieve-node-item">
              {isNavigableTarget(node) ? (
                <button
                  type="button"
                  className="pensieve-node-title-btn"
                  onClick={() => onOpenNode(node)}
                >
                  {node.display_name}
                </button>
              ) : (
                <span className="pensieve-node-title">{node.display_name}</span>
              )}
              <span
                className="pensieve-node-meta"
                title={node.entity_type === 'checklist_item' && node.owner_task_title ? `Task: ${node.owner_task_title}` : undefined}
              >
                {formatEntityType(node.entity_type)} &middot; {formatWorkState(node.work_state)}
                {node.entity_type === 'checklist_item' && node.owner_task_title ? ` · Task: ${node.owner_task_title}` : ''}
                {node.waiting_on_user && !node.pending_agent_action ? ' · waiting on you' : ''}
                {node.degree > 0 ? ` · ${node.degree} ${node.degree === 1 ? 'link' : 'links'}` : ''}
              </span>
              {node.pending_agent_action && <PendingAgentPill />}
              {node.decision_staged && <StagedAnswerPill />}
              <NodeLinksChips
                links={links}
                limit={INLINE_LINK_LIMIT_CARD}
                expanded={Boolean(expandedLinksByKey[node.id])}
                onToggleExpand={() => onToggleLinksExpanded(node.id)}
                onSelectLink={onSelectLink}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
