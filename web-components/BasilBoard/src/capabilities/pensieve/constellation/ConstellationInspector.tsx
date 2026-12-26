import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import IconButton from '@shared/controls/IconButton';
import EntityAttributeEditor from '@shared/graph/EntityAttributeEditor';
import EntityLinkEditorPopover from '@shared/graph/EntityLinkEditorPopover';
import { ConstellationFollowUpPill } from './ConstellationFollowUpBadge';
import EntityMergeDialog from '@shared/graph/EntityMergeDialog';
import { isNavigableGraphTarget, navigateGraphEntity } from '@shared/graph/entityGraphApi';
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
import { formatEntityTypeLabel } from '../pensieveEntityTypeLabels';
import { isReplyableEntityType } from '../graphEntityReplyApi';
import { StagedAnswerPill } from '../list/NodeLinksChips';
import type { ConstellationEdge, ConstellationNode } from './constellationScene';
import { EntityTypeSwatch, NodeStateSwatch, OpenInWindowIcon } from './ConstellationHeaderParts';
import ConstellationNodeRemoval from './ConstellationNodeRemoval';
import ConstellationInspectorDetails from './ConstellationInspectorDetails';
import InspectorTitle from './InspectorTitle';
import InspectorLatestResult from './InspectorLatestResult';
import ClearMessagesControl from './ClearMessagesControl';
import NeighborDataControls, { neighborControlCount } from './NeighborDataControls';
import type { NodeRemovedHandler } from './nodeRemoval';
import NodeRespondControls from '../NodeRespondControls';
import RecordFieldsEditor from '../RecordFieldsEditor';
import type { EntityDetails } from '../entityDetailsApi';
import {
  AttributesIcon,
  ConnectIcon,
  FocusIcon,
  LinkIcon,
  MergeIcon,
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
  /** Only the map has a connect mode. Lists leave this and `onToggleConnectMode` out, and the Connect on map button is not shown. */
  isConnecting?: boolean;
  navigation: GraphNavigationAdapter;
  onClose: () => void;
  onFocusHere: (node: ConstellationNode) => void;
  onToggleConnectMode?: (node: ConstellationNode) => void;
  /** The heading above the list of neighbors. The map says "Connected in map"; lists say "Linked items". */
  linksLabel?: string;
  onSelectNeighbor: (node: ConstellationNode) => void;
  onGraphChanged: () => void;
  /** A task was archived or deleted from the inspector. The map closes the inspector and says what happened. */
  onRemoved?: NodeRemovedHandler;
}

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
  isConnecting = false,
  navigation,
  onClose,
  onFocusHere,
  onToggleConnectMode,
  linksLabel = 'Connected in map',
  onSelectNeighbor,
  onGraphChanged,
  onRemoved,
}: ConstellationInspectorProps) {
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  const [showAttrEditor, setShowAttrEditor] = useState(false);
  const [showReply, setShowReply] = useState(false);
  const [mergeEntity, setMergeEntity] = useState<GraphEntity | null>(null);
  const [loadedDetails, setLoadedDetails] = useState<EntityDetails | null>(null);
  // Derived from the selected node on every render, so the first paint after switching items never shows the previous item's latest result or editable fields.
  const details = loadedDetails && loadedDetails.entity_id === node?.id ? loadedDetails : null;
  const [detailsRefresh, setDetailsRefresh] = useState(0);

  useEffect(() => {
    setShowLinkEditor(false);
    setShowAttrEditor(false);
    setShowReply(false);
    setMergeEntity(null);
    setLoadedDetails(null);
  }, [node?.id]);

  const refreshDetails = () => setDetailsRefresh((count) => count + 1);

  const handleRemoved: NodeRemovedHandler = (removed, message, undo) => {
    if (onRemoved) onRemoved(removed, message, undo);
    else {
      onClose();
      onGraphChanged();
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
    node.waitingOnUser || node.pendingAgentAction || node.decisionStaged || node.effortNum !== null || node.dueAt || node.lastSyncedAt || node.nextFollowUpMs != null,
  );

  return (
    <div className="constellation-inspector">
      <div key={node.id} className="constellation-inspector__body">
        <header className="constellation-inspector__header">
          <div className="constellation-inspector__titles">
            <div className="constellation-inspector__type-row">
              <span className="constellation-inspector__type">
                <EntityTypeSwatch entityType={node.entityType} />
                {formatEntityTypeLabel(node.entityType)}
              </span>
              {node.workState && (
                <span className="pensieve-stat-pill">
                  {formatSentenceLabel(node.workState, WORK_STATE_LABELS)}
                </span>
              )}
            </div>
            <InspectorTitle
              entityId={node.id}
              entityType={node.entityType}
              displayName={node.displayName}
              details={details}
              onRenamed={() => {
                refreshDetails();
                onGraphChanged();
              }}
              onConflict={refreshDetails}
            />
          </div>
          <div className="constellation-inspector__header-controls">
            <ConstellationNodeRemoval variant="header" node={node} onRemoved={handleRemoved} />
            {canOpen && (
              <IconButton
                size="sm"
                data-capability="open_window"
                tooltip="Open in a separate window"
                ariaLabel={`Open ${node.displayName} in a separate window`}
                onClick={() => navigateGraphEntity(targetObj, navigation)}
              >
                <OpenInWindowIcon size={14} />
              </IconButton>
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

        {details?.latest_result ? (
          <InspectorLatestResult
            result={details.latest_result}
            onOpenTask={navigation.openTask && node.sourceRecordId ? () => navigation.openTask?.(node.sourceRecordId as string) : undefined}
          />
        ) : (
          node.summary && <InspectorSummary content={node.summary} />
        )}

        <div className="constellation-inspector__section constellation-inspector__tools" aria-label="Graph tools">
          <div className="constellation-inspector__actions">
            <IconButton ariaLabel="Focus here" tooltip="Focus here: show only this item and what it connects to" onClick={() => onFocusHere(node)}>
              <FocusIcon />
            </IconButton>
            {onToggleConnectMode && (
              <IconButton
                ariaLabel={isConnecting ? 'Cancel connect' : 'Connect on map'}
                tooltip={isConnecting ? 'Cancel connecting' : 'Connect on map: pick another item on the map to link to'}
                active={isConnecting}
                onClick={() => onToggleConnectMode(node)}
              >
                <ConnectIcon />
              </IconButton>
            )}
            <IconButton
              ariaLabel="Add link"
              tooltip="Add link: connect this item to another one"
              active={showLinkEditor}
              onClick={() => {
                setShowLinkEditor((v) => !v);
                setShowAttrEditor(false);
              }}
            >
              <LinkIcon />
            </IconButton>
            <IconButton
              ariaLabel="Attributes"
              tooltip="Attributes: view and edit this item's fields"
              active={showAttrEditor}
              onClick={() => {
                setShowAttrEditor((v) => !v);
                setShowLinkEditor(false);
              }}
            >
              <AttributesIcon />
            </IconButton>
            {canMerge && (
              <IconButton
                ariaLabel="Merge"
                tooltip="Merge this item into another one"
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
              </IconButton>
            )}
            <NodeRespondControls
              layout="inline"
              node={node}
              details={details}
              replyOpen={showReply}
              onToggleReply={isReplyableEntityType(node.entityType) ? () => setShowReply((v) => !v) : undefined}
              onChanged={() => {
                refreshDetails();
                onGraphChanged();
              }}
            />
          </div>
        </div>

        {showReply && isReplyableEntityType(node.entityType) && (
          <div className="constellation-inspector__section">
            <GraphEntityReplyPanel entityId={node.id} />
          </div>
        )}

        {showLinkEditor && (
          <EntityLinkEditorPopover
            sourceEntityId={node.id}
            onLinked={onGraphChanged}
            onClose={() => setShowLinkEditor(false)}
          />
        )}


        {showAttrEditor && (
          <EntityAttributeEditor
            entityId={node.id}
            entityType={node.entityType}
            attributes={syntheticAttrs}
            onUpdated={onGraphChanged}
            onClose={() => setShowAttrEditor(false)}
          />
        )}

        {details?.record && details.editable_fields && (
          <RecordFieldsEditor
            key={`edit-${node.id}`}
            target={{ entityId: node.id, entityType: node.entityType, displayName: node.displayName, record: details.record }}
            fields={details.editable_fields}
            aliases={details.aliases ?? []}
            onSaved={() => {
              refreshDetails();
              onGraphChanged();
            }}
            onConflict={refreshDetails}
          />
        )}

        <ConstellationInspectorDetails
          key={node.id}
          entityId={node.id}
          version={`${node.workState ?? ''}|${node.waitingOnUser ? 1 : 0}|${node.lastSyncedAt ?? ''}|${detailsRefresh}`}
          navigation={navigation}
          onLoaded={setLoadedDetails}
        />

        {node.entityType === 'conversation' && node.sourceRecordId && (
          <div className="constellation-inspector__section constellation-inspector__data" aria-label="Data" data-capability-group="data">
            <h4 className="constellation-inspector__section-label">Data</h4>
            <div className="constellation-inspector__actions">
              <ClearMessagesControl
                entityId={node.id}
                onCleared={() => {
                  refreshDetails();
                  onGraphChanged();
                }}
              />
            </div>
          </div>
        )}

        {(connectedEdges.length > 0 || linkedCount > 0) && (
          <div className="constellation-inspector__section constellation-inspector__links">
            <div className="constellation-inspector__links-header">
              <h4 className="constellation-inspector__section-label">
                {linkedCount > connectedEdges.length
                  ? `${linksLabel} (${connectedEdges.length} of ${linkedCount} shown)`
                  : `${linksLabel} (${connectedEdges.length})`}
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
                  <li
                    key={edge.id}
                    className={`shared-graph-row constellation-inspector__link-row${canOpenNeighbor ? ' constellation-inspector__link-row--can-open' : ''}`}
                    style={{ '--row-actions': neighborControlCount(other, edge) + (canOpenNeighbor ? 1 : 0) } as CSSProperties}
                  >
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
                          {formatEntityTypeLabel(other.entityType)} · {formatSentenceLabel(edge.edgeType, EDGE_TYPE_LABELS)}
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
                    <NeighborDataControls neighbor={other} edge={edge} onLinkRemoved={onGraphChanged} onRemoved={handleRemoved} />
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
