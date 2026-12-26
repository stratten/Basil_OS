import type { GraphViewNodeLink } from '../pensieveApi';
import { formatEdgeType, formatEntityType } from '../pensieveFormat';
import { isNavigableTarget } from '../pensieveNavigation';
import { LinkItemMark } from './ItemMarks';

interface NodeLinksChipsProps {
  links: GraphViewNodeLink[];
  limit: number;
  expanded: boolean;
  onToggleExpand: () => void;
  onSelectLink: (link: GraphViewNodeLink) => void;
}

export default function NodeLinksChips({ links, limit, expanded, onToggleExpand, onSelectLink }: NodeLinksChipsProps) {
  if (links.length === 0) return null;
  const primary = links.slice(0, limit);
  const extra = links.slice(limit);

  const renderChip = (link: GraphViewNodeLink) => {
    const canOpen = isNavigableTarget(link);
    return (
      <button
        key={`${link.edge_id}:${link.entity_id}`}
        type="button"
        className={`pensieve-link-chip${canOpen ? ' pensieve-link-chip--openable' : ''}`}
        title={canOpen
          ? `${formatEdgeType(link.edge_type)}: ${link.display_name} (${formatEntityType(link.entity_type)}) — click to open`
          : `${formatEdgeType(link.edge_type)}: ${link.display_name} (${formatEntityType(link.entity_type)}) — click to filter linked items`}
        onClick={() => onSelectLink(link)}
      >
        <LinkItemMark link={link} />
        <span className="pensieve-link-chip__rel">{formatEdgeType(link.edge_type)}</span>
        <span className="pensieve-link-chip__name">{link.display_name}</span>
      </button>
    );
  };

  return (
    <div className="pensieve-links-wrap">
      <div className="pensieve-links-row">
        {primary.map(renderChip)}
        {extra.length > 0 && (
          <button
            type="button"
            className="pensieve-link-more"
            aria-expanded={expanded}
            onClick={onToggleExpand}
          >
            {expanded ? 'Show less' : `+${extra.length} more`}
          </button>
        )}
      </div>
      {extra.length > 0 && expanded && (
        <div className="pensieve-links-row pensieve-links-row--extra">
          {extra.map(renderChip)}
        </div>
      )}
    </div>
  );
}

/** Shared props for the card and table renderers. */
export interface PensieveListViewProps {
  expandedLinksByKey: Record<string, boolean>;
  onToggleLinksExpanded: (key: string) => void;
  onSelectLink: (link: GraphViewNodeLink) => void;
}

export function StagedAnswerPill() {
  return (
    <span
      className="pensieve-staged-pill"
      title="You staged an answer on this item. It reaches the agent when you send your staged decisions."
    >
      <span className="pensieve-staged-dot" aria-hidden="true" />
      Answer staged
    </span>
  );
}

export function PendingAgentPill() {
  return (
    <span
      className="pensieve-pending-pill"
      title="Your response was sent and is waiting on the agent to finish and clear this item."
    >
      <span className="pensieve-loading-dot" aria-hidden="true" />
      Sent · awaiting agent
    </span>
  );
}
