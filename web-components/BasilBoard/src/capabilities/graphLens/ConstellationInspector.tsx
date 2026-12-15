import { useEffect, useMemo, useState } from 'react';
import EntityAttributeEditor from '@shared/graph/EntityAttributeEditor';
import EntityLinkEditorPopover from '@shared/graph/EntityLinkEditorPopover';
import EntityMergeDialog from '@shared/graph/EntityMergeDialog';
import { deleteGraphEntity, isNavigableGraphTarget, navigateGraphEntity } from '@shared/graph/entityGraphApi';
import {
  MERGEABLE_ENTITY_TYPES,
  type GraphEntity,
  type GraphNavigationAdapter,
} from '@shared/graph/types';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import '@shared/graph/entity-graph-panel.css';
import HomeMarkdown from '../../home/HomeMarkdown';
import { sanitizeRichText } from '../../todos/richTextSanitize';
import type { ConstellationEdge, ConstellationNode } from './constellationScene';

function OpenInWindowIcon({ size = 14 }: { size?: number }) {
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
  nodeById: Map<string, ConstellationNode>;
  isConnecting: boolean;
  navigation: GraphNavigationAdapter;
  onClose: () => void;
  onFocusHere: (node: ConstellationNode) => void;
  onToggleConnectMode: (node: ConstellationNode) => void;
  onSelectNeighbor: (node: ConstellationNode) => void;
  onGraphChanged: () => void;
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
  nodeById,
  isConnecting,
  navigation,
  onClose,
  onFocusHere,
  onToggleConnectMode,
  onSelectNeighbor,
  onGraphChanged,
}: ConstellationInspectorProps) {
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  const [showAttrEditor, setShowAttrEditor] = useState(false);
  const [mergeEntity, setMergeEntity] = useState<GraphEntity | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setShowLinkEditor(false);
    setShowAttrEditor(false);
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
    node.workState || node.waitingOnUser || node.effortNum !== null || node.dueAt || node.lastSyncedAt,
  );

  return (
    <div className="constellation-inspector">
      <div key={node.id} className="constellation-inspector__body">
        <header className="constellation-inspector__header">
          <div className="constellation-inspector__titles">
            <span className="constellation-inspector__type">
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
              <span className="graph-lens-stat-pill">
                {formatSentenceLabel(node.workState, WORK_STATE_LABELS)}
              </span>
            )}
            {node.waitingOnUser && (
              <span className="graph-lens-stat-pill graph-lens-stat-pill--attention">Needs your input</span>
            )}
            {node.effortNum !== null && (
              <span className="graph-lens-stat-pill">Effort {node.effortNum}</span>
            )}
            {node.dueAt && (
              <span className="graph-lens-stat-pill">Due {node.dueAt.slice(0, 10)}</span>
            )}
            {node.lastSyncedAt && (
              <span className="graph-lens-stat-pill">Synced {node.lastSyncedAt.slice(0, 16).replace('T', ' ')}</span>
            )}
          </div>
        )}

        {node.summary && <InspectorSummary content={node.summary} />}

        <div className="constellation-inspector__section constellation-inspector__tools">
          <div className="constellation-inspector__actions">
            <button
              type="button"
              className="shared-graph-btn"
              onClick={() => onFocusHere(node)}
            >
              Focus here
            </button>
            <button
              type="button"
              className={`shared-graph-btn${isConnecting ? ' shared-graph-btn--primary' : ''}`}
              onClick={() => onToggleConnectMode(node)}
            >
              {isConnecting ? 'Cancel connect' : 'Connect on map'}
            </button>
            <button
              type="button"
              className={`shared-graph-btn${showLinkEditor ? ' shared-graph-btn--primary' : ''}`}
              onClick={() => {
                setShowLinkEditor((v) => !v);
                setShowAttrEditor(false);
              }}
            >
              Add link
            </button>
            <button
              type="button"
              className={`shared-graph-btn${showAttrEditor ? ' shared-graph-btn--primary' : ''}`}
              onClick={() => {
                setShowAttrEditor((v) => !v);
                setShowLinkEditor(false);
              }}
            >
              Attributes
            </button>
            {canMerge && (
              <button
                type="button"
                className="shared-graph-btn"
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
                Merge
              </button>
            )}
            {confirmingDelete ? (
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
                className="shared-graph-btn shared-graph-btn--danger"
                onClick={() => setConfirmingDelete(true)}
              >
                Delete
              </button>
            )}
          </div>
          {deleteError && <p className="shared-graph-error">{deleteError}</p>}
        </div>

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
            attributes={syntheticAttrs}
            onUpdated={onGraphChanged}
            onClose={() => setShowAttrEditor(false)}
          />
        )}

        {connectedEdges.length > 0 && (
          <div className="constellation-inspector__section constellation-inspector__links">
            <h4 className="constellation-inspector__section-label">
              Connected in map ({connectedEdges.length})
            </h4>
            <ul className="shared-graph-list">
              {connectedEdges.slice(0, 12).map((edge) => {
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
                      <span className="shared-graph-row__meta">
                        {formatSentenceLabel(other.entityType, ENTITY_TYPE_LABELS)} · {formatSentenceLabel(edge.edgeType, EDGE_TYPE_LABELS)}
                        {edge.state === 'suggested' ? ' · Suggested' : ''}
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
