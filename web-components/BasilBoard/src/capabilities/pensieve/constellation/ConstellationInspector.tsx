import { useEffect, useMemo, useState } from 'react';
import EntityAttributeEditor from '@shared/graph/EntityAttributeEditor';
import EntityLinkEditorPopover from '@shared/graph/EntityLinkEditorPopover';
import { ConstellationFollowUpPill } from './ConstellationFollowUpBadge';
import EntityMergeDialog from '@shared/graph/EntityMergeDialog';
import { deleteGraphEntity, isNavigableGraphTarget, navigateGraphEntity } from '@shared/graph/entityGraphApi';
import {
  MERGEABLE_ENTITY_TYPES,
  type GraphEntity,
  type GraphNavigationAdapter,
} from '@shared/graph/types';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import '@shared/graph/entity-graph-panel.css';
import HomeMarkdown from '../../../home/HomeMarkdown';
import { sanitizeRichText } from '../../../todos/richTextSanitize';
import GraphEntityReplyPanel from '../GraphEntityReplyPanel';
import { isReplyableEntityType } from '../graphEntityReplyApi';
import { StagedAnswerPill } from '../list/NodeLinksChips';
import type { ConstellationEdge, ConstellationNode } from './constellationScene';
import { EntityTypeSwatch, NodeStateSwatch, OpenInWindowIcon } from './ConstellationHeaderParts';
import ConstellationNodeRemoval from './ConstellationNodeRemoval';
import ConstellationInspectorDetails from './ConstellationInspectorDetails';
import {
  AttributesIcon,
  ConnectIcon,
  FocusIcon,
  LinkIcon,
  MergeIcon,
  ReplyIcon,
  TrashIcon,
} from './ConstellationActionIcons';
import './constellation-inspector-actions.css';

const HTML_CONTENT_PATTERN = /<\/?(?:p|div|ul|ol|li|br|strong|b|em|i|u|code|pre|a|h[1-6]|blockquote)\b[^>]*>/i;

function InspectorSummary({ content }: { content: string }) {
  const isHtml = useMemo(() => HTML_CONTENT_PATTERN.test(content), [content]);
  const sanitizedHtml = useMemo(
    () => (isHtml ? sanitizeRichText(content) : ''),
    [content, isHtml],
  );

  if (isHtml) {
    if (!sanitizedHtml.trim()) return null;
    return (
      <div
        className="constellation-inspector__summary home-markdown home-markdown-task"
        dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
      />
    );
  }

  return (
    <div className="constellation-inspector__summary">
      <HomeMarkdown content={content} variant="task" />
    </div>
  );
}

export interface ConstellationInspectorProps {
  node: ConstellationNode | null;
  connectedEdges: ConstellationEdge[];
  /** Links in the loaded data, including ones the layout caps currently hide. */
  linkedCount?: number;
  isExpanded?: boolean;
  onToggleExpanded?: () => void;
  nodeById: Map<string, ConstellationNode>;
  isConnecting: boolean;
  navigation: GraphNavigationAdapter;
  onClose: () => void;
  onFocusHere: (node: ConstellationNode) => void;
  onToggleConnectMode: (node: ConstellationNode) => void;
  onSelectNeighbor: (node: ConstellationNode) => void;
  onGraphChanged: () => void;
  /** A task was archived or deleted from the inspector. The map closes the inspector and says what happened. */
  onRemoved?: (node: ConstellationNode, message: string) => void;
}

const ENTITY_TYPE_LABELS: Record<string, string> = {
  agent_task: 'Agent task',
  checklist_item: 'Checklist item',
  todo: 'To-do',
  meeting: 'Meeting',
  conversation: 'Conversation',
  contact: 'Contact',
  external_record: 'External link',
  topic: 'Topic',
  concept: 'Concept',
};

const WORK_STATE_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_user: 'Waiting on you',
  waiting_external: 'Waiting on others',
  done: 'Done',
  canceled: 'Canceled',
  archived: 'Archived',
  untracked: 'Untracked',
};

const EDGE_TYPE_LABELS: Record<string, string> = {
  belongs_to: 'Belongs to',
  touches: 'Touches',
  derived_from: 'Derived from',
  relates_to: 'Related to',
  annotates: 'Note on',
  blocks: 'Blocks',
  depends_on: 'Depends on',
  duplicates: 'Duplicates',
  supersedes: 'Supersedes',
  handoff_proposed: 'Handoff',
  mentions: 'Mentions',
  about: 'About',
};

function formatSentenceLabel(raw: string, lookup: Record<string, string>): string {
  if (lookup[raw]) return lookup[raw];
  const spaced = raw.replace(/_/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : raw;
}

export default function ConstellationInspector({
  node,
  connectedEdges,
  linkedCount = connectedEdges.length,
  isExpanded = false,
  onToggleExpanded,
  nodeById,
  isConnecting,
  navigation,
  onClose,
  onFocusHere,
  onToggleConnectMode,
  onSelectNeighbor,
  onGraphChanged,
  onRemoved,
}: ConstellationInspectorProps) {
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  const [showAttrEditor, setShowAttrEditor] = useState(false);
  const [showReply, setShowReply] = useState(false);
  const [mergeEntity, setMergeEntity] = useState<GraphEntity | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setShowLinkEditor(false);
    setShowAttrEditor(false);
    setShowReply(false);
    setMergeEntity(null);
    setConfirmingDelete(false);
    setDeleting(false);
    setDeleteError(null);
  }, [node?.id]);

  const handleDeleteEntity = async () => {
    if (!node || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteGraphEntity(node.id);
      onClose();
      onGraphChanged();
    } catch (err: unknown) {
      setDeleteError(err instanceof Error ? err.message : 'Could not delete entity.');
      setDeleting(false);
    }
  };

  if (!node) return null;

  const targetObj = {
    entity_type: node.entityType,
    source_record_id: node.sourceRecordId,
    owner_session_id: node.ownerSessionId,
    canonical_key: node.canonicalKey,
    display_name: node.displayName,
    metadata: node.openUrl ? { open_url: node.openUrl } : undefined,
  };
  const canOpen = isNavigableGraphTarget(targetObj, navigation);
  const canMerge = MERGEABLE_ENTITY_TYPES.has(node.entityType);

  const syntheticAttrs = Object.entries(node.attributes ?? {}).map(([key, value]) => ({
    id: `${node.id}:${key}`,
    entity_id: node.id,
    attr_key: key,
    value_type: typeof value === 'number' ? 'number' : 'text',
    value,
    state: 'active' as const,
    origin: 'user' as const,
    last_actor: 'user' as const,
    reason: '',
  }));

  const hasBadges = Boolean(
    node.workState || node.waitingOnUser || node.effortNum !== null || node.dueAt || node.lastSyncedAt || node.nextFollowUpMs != null,
  );

  return (
    <div className="constellation-inspector">
      <div key={node.id} className="constellation-inspector__body">
        <header className="constellation-inspector__header">
          <div className="constellation-inspector__titles">
            <span className="constellation-inspector__type">
              <EntityTypeSwatch entityType={node.entityType} />
              {formatSentenceLabel(node.entityType, ENTITY_TYPE_LABELS)}
            </span>
            <h3 className="constellation-inspector__name">{node.displayName}</h3>
          </div>
          <div className="constellation-inspector__header-controls">
            {canOpen && (
              <button
                type="button"
                className="constellation-inspector__open-btn"
                title="Open in a separate window"
                aria-label={`Open ${node.displayName} in a separate window`}
                onClick={() => navigateGraphEntity(targetObj, navigation)}
              >
                <OpenInWindowIcon size={14} />
              </button>
            )}
            <WindowControlButton
              kind="close"
              label="Close inspector"
              className="constellation-inspector__close"
              onClick={onClose}
            />
          </div>
        </header>

        {hasBadges && (
          <div className="constellation-inspector__badges">
            {node.workState && (
              <span className="pensieve-stat-pill">
                {formatSentenceLabel(node.workState, WORK_STATE_LABELS)}
              </span>
            )}
            {node.pendingAgentAction ? (
              <span
                className="pensieve-pending-pill"
                title="Your response was sent and is waiting on the agent to finish and clear this item."
              >
                <span className="pensieve-loading-dot" aria-hidden="true" />
                Sent · awaiting agent
              </span>
            ) : node.waitingOnUser ? (
              <span className="pensieve-stat-pill pensieve-stat-pill--attention">Needs your input</span>
            ) : null}
            {node.decisionStaged && <StagedAnswerPill />}
            {node.nextFollowUpMs != null && <ConstellationFollowUpPill dueMs={node.nextFollowUpMs} />}
            {node.effortNum !== null && (
              <span className="pensieve-stat-pill">Effort {node.effortNum}</span>
            )}
            {node.dueAt && (
              <span className="pensieve-stat-pill">Due {node.dueAt.slice(0, 10)}</span>
            )}
            {node.lastSyncedAt && (
              <span className="pensieve-stat-pill">Synced {node.lastSyncedAt.slice(0, 16).replace('T', ' ')}</span>
            )}
          </div>
        )}

        {node.summary && <InspectorSummary content={node.summary} />}

        <div className="constellation-inspector__section constellation-inspector__tools">
          <div className="constellation-inspector__actions">
            <button
              type="button"
              className="constellation-inspector__icon-btn"
              aria-label="Focus here"
              title="Focus here: show only this item and what it connects to"
              data-tooltip-instant=""
              onClick={() => onFocusHere(node)}
            >
              <FocusIcon />
            </button>
            {isReplyableEntityType(node.entityType) && (
              <button
                type="button"
                className={`constellation-inspector__icon-btn${showReply ? ' constellation-inspector__icon-btn--active' : ''}`}
                aria-label="Reply or follow up"
                aria-expanded={showReply}
                title="Reply or follow up"
                data-tooltip-instant=""
                onClick={() => setShowReply((v) => !v)}
              >
                <ReplyIcon />
              </button>
            )}
            <button
              type="button"
              className={`constellation-inspector__icon-btn${isConnecting ? ' constellation-inspector__icon-btn--active' : ''}`}
              aria-label={isConnecting ? 'Cancel connect' : 'Connect on map'}
              aria-pressed={isConnecting}
              title={isConnecting ? 'Cancel connecting' : 'Connect on map: pick another item on the map to link to'}
              data-tooltip-instant=""
              onClick={() => onToggleConnectMode(node)}
            >
              <ConnectIcon />
            </button>
            <button
              type="button"
              className={`constellation-inspector__icon-btn${showLinkEditor ? ' constellation-inspector__icon-btn--active' : ''}`}
              aria-label="Add link"
              aria-pressed={showLinkEditor}
              title="Add link: connect this item to another one"
              data-tooltip-instant=""
              onClick={() => {
                setShowLinkEditor((v) => !v);
                setShowAttrEditor(false);
              }}
            >
              <LinkIcon />
            </button>
            <button
              type="button"
              className={`constellation-inspector__icon-btn${showAttrEditor ? ' constellation-inspector__icon-btn--active' : ''}`}
              aria-label="Attributes"
              aria-pressed={showAttrEditor}
              title="Attributes: view and edit this item's fields"
              data-tooltip-instant=""
              onClick={() => {
                setShowAttrEditor((v) => !v);
                setShowLinkEditor(false);
              }}
            >
              <AttributesIcon />
            </button>
            {canMerge && (
              <button
                type="button"
                className="constellation-inspector__icon-btn"
                aria-label="Merge"
                title="Merge this item into another one"
                data-tooltip-instant=""
                onClick={() =>
                  setMergeEntity({
                    id: node.id,
                    entity_type: node.entityType,
                    display_name: node.displayName,
                    canonical_key: node.canonicalKey ?? null,
                    source_table: null,
                    source_record_id: node.sourceRecordId ?? null,
                    summary: node.summary,
                    status: 'active',
                    origin: 'user',
                    last_actor: 'user',
                    metadata: {},
                  })
                }
              >
                <MergeIcon />
              </button>
            )}
            {node.entityType === 'agent_task' && node.sourceRecordId ? (
              <ConstellationNodeRemoval
                variant="icon"
                node={node}
                onRemoved={(removed, message) => {
                  if (onRemoved) onRemoved(removed, message);
                  else {
                    onClose();
                    onGraphChanged();
                  }
                }}
              />
            ) : confirmingDelete ? (
              <>
                <button
                  type="button"
                  className="shared-graph-btn shared-graph-btn--danger"
                  disabled={deleting}
                  onClick={() => void handleDeleteEntity()}
                >
                  {deleting ? 'Deleting...' : 'Confirm delete'}
                </button>
                <button
                  type="button"
                  className="shared-graph-btn"
                  disabled={deleting}
                  onClick={() => setConfirmingDelete(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className="constellation-inspector__icon-btn constellation-inspector__icon-btn--danger"
                aria-label="Delete"
                title="Delete this item and its links from the graph"
                data-tooltip-instant=""
                onClick={() => setConfirmingDelete(true)}
              >
                <TrashIcon />
              </button>
            )}
          </div>
          {deleteError && <p className="shared-graph-error">{deleteError}</p>}
        </div>

        <ConstellationInspectorDetails
          key={node.id}
          entityId={node.id}
          version={`${node.workState ?? ''}|${node.waitingOnUser ? 1 : 0}|${node.lastSyncedAt ?? ''}`}
          navigation={navigation}
        />

        {showLinkEditor && (
          <EntityLinkEditorPopover
            sourceEntityId={node.id}
            onLinked={onGraphChanged}
            onClose={() => setShowLinkEditor(false)}
          />
        )}

        {showReply && isReplyableEntityType(node.entityType) && (
          <div className="constellation-inspector__section">
            <GraphEntityReplyPanel entityId={node.id} />
          </div>
        )}

        {showAttrEditor && (
          <EntityAttributeEditor
            entityId={node.id}
            attributes={syntheticAttrs}
            onUpdated={onGraphChanged}
            onClose={() => setShowAttrEditor(false)}
          />
        )}

        {(connectedEdges.length > 0 || linkedCount > 0) && (
          <div className="constellation-inspector__section constellation-inspector__links">
            <div className="constellation-inspector__links-header">
              <h4 className="constellation-inspector__section-label">
                {linkedCount > connectedEdges.length
                  ? `Connected in map (${connectedEdges.length} of ${linkedCount} shown)`
                  : `Connected in map (${connectedEdges.length})`}
              </h4>
              {onToggleExpanded && (isExpanded || linkedCount > connectedEdges.length) && (
                <button
                  type="button"
                  className="shared-graph-link-btn constellation-inspector__expand-btn"
                  aria-pressed={isExpanded}
                  onClick={onToggleExpanded}
                >
                  {isExpanded ? 'Show fewer' : 'Show all on map'}
                </button>
              )}
            </div>
            <ul className="shared-graph-list">
              {connectedEdges.map((edge) => {
                const otherId = edge.fromId === node.id ? edge.toId : edge.fromId;
                const other = nodeById.get(otherId);
                if (!other) return null;
                const neighborTarget = {
                  entity_type: other.entityType,
                  source_record_id: other.sourceRecordId,
                  owner_session_id: other.ownerSessionId,
                  canonical_key: other.canonicalKey,
                  display_name: other.displayName,
                  metadata: other.openUrl ? { open_url: other.openUrl } : undefined,
                };
                const canOpenNeighbor = isNavigableGraphTarget(neighborTarget, navigation);
                return (
                  <li key={edge.id} className="shared-graph-row constellation-inspector__link-row">
                    <div className="shared-graph-row__main">
                      <button
                        type="button"
                        className="shared-graph-link-btn"
                        onClick={() => onSelectNeighbor(other)}
                      >
                        {other.displayName}
                      </button>
                      <span className="shared-graph-row__meta constellation-inspector__link-meta">
                        <NodeStateSwatch node={other} />
                        <span className="constellation-inspector__link-meta-text">
                          {formatSentenceLabel(other.entityType, ENTITY_TYPE_LABELS)} · {formatSentenceLabel(edge.edgeType, EDGE_TYPE_LABELS)}
                          {edge.state === 'suggested' ? ' · Suggested' : ''}
                        </span>
                      </span>
                    </div>
                    {canOpenNeighbor && (
                      <button
                        type="button"
                        className="constellation-inspector__row-open"
                        title="Open in a separate window"
                        aria-label={`Open ${other.displayName} in a separate window`}
                        onClick={(event) => {
                          event.stopPropagation();
                          navigateGraphEntity(neighborTarget, navigation);
                        }}
                      >
                        <OpenInWindowIcon size={13} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      <EntityMergeDialog
        sourceEntity={mergeEntity}
        onClose={() => setMergeEntity(null)}
        onMerged={() => {
          onGraphChanged();
          onClose();
        }}
      />
    </div>
  );
}
