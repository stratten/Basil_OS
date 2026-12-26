import { useMemo, useState } from 'react';
import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog';
import EntityAttributeEditor from '@shared/graph/EntityAttributeEditor';
import EntityLinkEditorPopover from '@shared/graph/EntityLinkEditorPopover';
import EntityMergeDialog from '@shared/graph/EntityMergeDialog';
import RecordAttributesChip from '@shared/graph/RecordAttributesChip';
import { MERGEABLE_ENTITY_TYPES, type GraphEntity as SharedGraphEntity } from '@shared/graph/types';
import '@shared/graph/entity-graph-panel.css';
import { openAgentTaskOrigin, openDetachedAgentTask, openExternalUrl } from '../../services/bridge';
import {
  refreshTaskGraphContext,
  reviewAttributeAndRefresh,
  reviewEdgeAndRefresh,
  useTaskGraphContext,
} from '../../store/entityGraphStore';
import OverviewDockSection from '../OverviewDockSection';
import './EntityLinksSection.css';

interface EntityLinksSectionProps {
  rootTaskId: string;
}

const OVERVIEW_ROW_LIMIT = 4;

interface NavigableEntityTarget {
  entity_type: string;
  source_record_id?: string | null;
  owner_session_id?: string | null;
  canonical_key?: string | null;
  display_name: string;
}

interface OverviewRow {
  id: string;
  label: string;
  meta: string;
  tag?: string;
  priority: number;
  target?: NavigableEntityTarget;
}

function formatType(value: string): string {
  return value.replace(/_/g, ' ');
}

function extractHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/https?:\/\/[^\s<>"')\]]+/i);
  return match ? match[0] : null;
}

function isNavigableTarget(target: NavigableEntityTarget | undefined): boolean {
  if (!target) return false;
  if (target.entity_type === 'agent_task' && target.source_record_id) return true;
  if (target.entity_type === 'checklist_item' && target.owner_session_id) return true;
  if (target.entity_type === 'todo' && target.source_record_id) return true;
  if (target.entity_type === 'meeting' && target.source_record_id) return true;
  if (target.entity_type === 'conversation' && target.source_record_id) return true;
  if (target.entity_type === 'external_record' && (extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name))) {
    return true;
  }
  return false;
}

function openEntityTarget(target: NavigableEntityTarget | undefined): boolean {
  if (!target) return false;
  if (target.entity_type === 'agent_task' && target.source_record_id) {
    openDetachedAgentTask(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'checklist_item' && target.owner_session_id) {
    openDetachedAgentTask(target.owner_session_id);
    return true;
  }
  if (target.entity_type === 'todo' && target.source_record_id) {
    openAgentTaskOrigin('todo', target.source_record_id);
    return true;
  }
  if (target.entity_type === 'meeting' && target.source_record_id) {
    openAgentTaskOrigin('meeting', target.source_record_id);
    return true;
  }
  if (target.entity_type === 'conversation' && target.source_record_id) {
    openAgentTaskOrigin('conversation', target.source_record_id);
    return true;
  }
  if (target.entity_type === 'external_record') {
    const url = extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name);
    if (url) {
      openExternalUrl(url);
      return true;
    }
  }
  return false;
}

function formatOwnerContext(ownerTaskTitle?: string | null, ownerSessionId?: string | null): string {
  const title = ownerTaskTitle?.trim();
  if (title) return `Task: ${title}`;
  if (ownerSessionId) return `Task ${ownerSessionId.slice(0, 8)}`;
  return '';
}

export default function EntityLinksSection({ rootTaskId }: EntityLinksSectionProps) {
  const { context, state, error } = useTaskGraphContext(rootTaskId);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  const [showAttrEditor, setShowAttrEditor] = useState(false);
  const [mergeSource, setMergeSource] = useState<SharedGraphEntity | null>(null);

  const taskEntityId = context?.task_entity?.id;
  const neighbors = context?.neighborhood?.neighbors ?? {};

  // Double-guard on the client: self-owned checklist items already live in the task's Checklist section.
  const edges = useMemo(() => {
    const rawEdges = context?.neighborhood?.edges ?? [];
    return rawEdges.filter((edge) => {
      const otherId = edge.from_entity_id === taskEntityId ? edge.to_entity_id : edge.from_entity_id;
      const other = neighbors[otherId];
      if (
        edge.edge_type === 'belongs_to'
        && edge.origin === 'system'
        && edge.to_entity_id === taskEntityId
        && other?.entity_type === 'checklist_item'
      ) {
        return false;
      }
      return true;
    });
  }, [context?.neighborhood?.edges, neighbors, taskEntityId]);

  const attributes = context?.neighborhood?.attributes ?? [];
  const relatedWork = context?.related_work ?? [];
  const annotations = context?.annotations ?? [];
  const incomingAnnotations = context?.incoming_annotations ?? [];

  const suggestedCount = useMemo(() => {
    const edgeSuggestions = edges.filter((e) => e.state === 'suggested').length;
    const attrSuggestions = attributes.filter((a) => a.state === 'suggested').length;
    return edgeSuggestions + attrSuggestions;
  }, [attributes, edges]);

  const prioritizedRows = useMemo<OverviewRow[]>(() => {
    const rows: OverviewRow[] = [];

    for (const edge of edges) {
      const otherId = edge.from_entity_id === taskEntityId ? edge.to_entity_id : edge.from_entity_id;
      const other = neighbors[otherId];
      const isSuggested = edge.state === 'suggested';
      const ownerCtx = other?.entity_type === 'checklist_item'
        ? formatOwnerContext(other.owner_task_title, other.owner_session_id)
        : '';
      rows.push({
        id: `edge:${edge.id}`,
        label: other?.display_name ?? otherId,
        meta: [
          `${formatType(other?.entity_type ?? 'entity')} · ${formatType(edge.edge_type)}`,
          ownerCtx,
        ].filter(Boolean).join(' · '),
        tag: isSuggested ? 'Suggested' : undefined,
        priority: isSuggested ? 0 : 2,
        target: other,
      });
    }

    for (const attr of attributes) {
      const isSuggested = attr.state === 'suggested';
      rows.push({
        id: `attr:${attr.id}`,
        label: `${attr.attr_key}: ${String(attr.value)}`,
        meta: attr.reason || 'Attribute',
        tag: isSuggested ? 'Suggested' : undefined,
        priority: isSuggested ? 0 : 3,
      });
    }

    for (const item of relatedWork) {
      const ownerCtx = item.entity_type === 'checklist_item'
        ? formatOwnerContext(item.owner_task_title, item.owner_session_id)
        : '';
      rows.push({
        id: `rel:${item.id}`,
        label: item.display_name,
        meta: [
          ownerCtx || formatType(item.entity_type),
          formatType(item.work_state ?? 'linked'),
        ].filter(Boolean).join(' · '),
        tag: item.waiting_on_user ? 'Waiting on you' : 'Overlap',
        priority: item.waiting_on_user ? 1 : 2,
        target: item,
      });
    }

    for (const ann of annotations) {
      rows.push({
        id: `ann:${ann.id}`,
        label: ann.from_display_name,
        meta: ann.reason,
        tag: 'Note',
        priority: 1,
      });
    }

    for (const iann of incomingAnnotations) {
      rows.push({
        id: `iann:${iann.id}`,
        label: iann.from_display_name,
        meta: iann.reason,
        tag: 'Context',
        priority: 1,
      });
    }

    return rows.sort((a, b) => a.priority - b.priority);
  }, [annotations, attributes, edges, incomingAnnotations, neighbors, relatedWork, taskEntityId]);

  if (!rootTaskId) return null;

  const totalCount = prioritizedRows.length;
  if (totalCount === 0 && state !== 'error') {
    return null;
  }

  const previewRows = prioritizedRows.slice(0, OVERVIEW_ROW_LIMIT);

  const handleOpenTarget = (target: NavigableEntityTarget | undefined) => {
    if (openEntityTarget(target)) {
      setModalOpen(false);
    }
  };

  const handleEdgeReview = async (edgeId: string, action: 'undo' | 'accept' | 'dismiss') => {
    setBusyId(edgeId);
    try {
      await reviewEdgeAndRefresh(rootTaskId, edgeId, action);
    } finally {
      setBusyId(null);
    }
  };

  const handleAttrReview = async (attrId: string, action: 'undo' | 'accept' | 'dismiss') => {
    setBusyId(attrId);
    try {
      await reviewAttributeAndRefresh(rootTaskId, attrId, action);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <OverviewDockSection
        className="entity-links-overview"
        ariaLabel="Shared Work and Linked Entities"
        actions={<RecordAttributesChip entityType="agent_task" sourceRecordId={rootTaskId} />}
        header={(
          <>
            <span className="entity-links-overview__title">Shared Work &amp; Links</span>
            <span className="entity-links-overview__count">
              {totalCount} {totalCount === 1 ? 'item' : 'items'}
            </span>
            {suggestedCount > 0 && (
              <span className="entity-links-overview__flag">
                {suggestedCount} suggested
              </span>
            )}
            {state === 'error' && <span className="entity-links-overview__flag">Needs a retry</span>}
          </>
        )}
      >
        {state === 'error' && error && (
          <div className="entity-links-overview__error-row" role="alert">
            <p className="entity-links-overview__error">{error}</p>
            <button
              type="button"
              className="entity-links-btn"
              onClick={() => void refreshTaskGraphContext(rootTaskId)}
            >
              Retry
            </button>
          </div>
        )}

        {previewRows.length > 0 && (
          <ul className="entity-links-overview__rows" aria-label="Top linked work">
            {previewRows.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="entity-links-overview__row"
                  onClick={() => {
                    if (row.target && isNavigableTarget(row.target)) {
                      openEntityTarget(row.target);
                    } else {
                      setModalOpen(true);
                    }
                  }}
                >
                  <span className="entity-links-overview__text">
                    <span className="entity-links-overview__row-title">{row.label}</span>
                    <span className="entity-links-overview__row-sub">{row.meta}</span>
                  </span>
                  {row.tag && <span className="entity-links-overview__row-tag">{row.tag}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}

        {totalCount > 0 && (
          <button
            type="button"
            className="entity-links-overview__open"
            onClick={() => setModalOpen(true)}
          >
            {totalCount > previewRows.length ? `Show all ${totalCount}` : 'Manage links'}
          </button>
        )}
      </OverviewDockSection>

      {modalOpen && (
        <BasilModalDialog
          title="Shared Work & Links"
          size="wide"
          onClose={() => {
            setModalOpen(false);
            setShowLinkEditor(false);
            setShowAttrEditor(false);
          }}
          testId="entity-links-modal"
        >
          <div className="entity-links-modal-body">
            {taskEntityId && (
              <div className="shared-graph-panel__actions">
                <button
                  type="button"
                  className="entity-links-btn entity-links-btn--primary"
                  onClick={() => {
                    setShowLinkEditor((v) => !v);
                    setShowAttrEditor(false);
                  }}
                >
                  + Link entity
                </button>
                <button
                  type="button"
                  className="entity-links-btn"
                  onClick={() => {
                    setShowAttrEditor((v) => !v);
                    setShowLinkEditor(false);
                  }}
                >
                  Edit attributes
                </button>
              </div>
            )}

            {showLinkEditor && taskEntityId && (
              <EntityLinkEditorPopover
                sourceEntityId={taskEntityId}
                onLinked={() => void refreshTaskGraphContext(rootTaskId)}
                onClose={() => setShowLinkEditor(false)}
              />
            )}

            {showAttrEditor && taskEntityId && (
              <EntityAttributeEditor
                entityId={taskEntityId}
                entityType="agent_task"
                attributes={attributes}
                onUpdated={() => void refreshTaskGraphContext(rootTaskId)}
                onClose={() => setShowAttrEditor(false)}
              />
            )}

            {incomingAnnotations.length > 0 && (
              <section className="entity-links-modal-group" aria-label="Incoming linked context">
                <h4 className="entity-links-modal-heading">Linked Context ({incomingAnnotations.length})</h4>
                <ul className="entity-links-list">
                  {incomingAnnotations.map((ann) => (
                    <li key={ann.id} className="entity-links-row">
                      <div className="entity-links-row-main">
                        <span className="entity-links-row-label">{ann.reason}</span>
                        <span className="entity-links-row-meta">
                          From {ann.from_display_name}
                          {ann.target_display_name ? ` · on ${ann.target_display_name}` : ''}
                        </span>
                      </div>
                      {ann.from_root_task_id && (
                        <div className="entity-links-actions">
                          <button
                            type="button"
                            className="entity-links-btn"
                            onClick={() => {
                              openDetachedAgentTask(ann.from_root_task_id!);
                              setModalOpen(false);
                            }}
                          >
                            Open
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {edges.length > 0 && (
              <section className="entity-links-modal-group" aria-label="Linked entities">
                <h4 className="entity-links-modal-heading">Linked entities ({edges.length})</h4>
                <ul className="entity-links-list">
                  {edges.map((edge) => {
                    const otherId = edge.from_entity_id === taskEntityId ? edge.to_entity_id : edge.from_entity_id;
                    const other = neighbors[otherId];
                    const canOpen = isNavigableTarget(other);
                    const ownerCtx = other?.entity_type === 'checklist_item'
                      ? formatOwnerContext(other.owner_task_title, other.owner_session_id)
                      : '';
                    return (
                      <li key={edge.id} className="entity-links-row">
                        <div className="entity-links-row-main">
                          {canOpen ? (
                            <button
                              type="button"
                              className="entity-links-row-link"
                              onClick={() => handleOpenTarget(other)}
                            >
                              {other?.display_name ?? otherId}
                            </button>
                          ) : (
                            <span className="entity-links-row-label">
                              {other?.display_name ?? otherId}
                            </span>
                          )}
                          <span className="entity-links-row-meta">
                            {formatType(other?.entity_type ?? 'entity')} &middot; {formatType(edge.edge_type)}
                            {ownerCtx ? ` · ${ownerCtx}` : ''}
                            {edge.state === 'suggested' ? ' (suggested)' : ''}
                            {edge.reason ? ` — ${edge.reason}` : ''}
                          </span>
                        </div>
                        <div className="entity-links-actions">
                          {canOpen && (
                            <button
                              type="button"
                              className="entity-links-btn"
                              onClick={() => handleOpenTarget(other)}
                            >
                              Open
                            </button>
                          )}
                          {other && MERGEABLE_ENTITY_TYPES.has(other.entity_type) && (
                            <button
                              type="button"
                              className="entity-links-btn"
                              onClick={() => setMergeSource(other)}
                            >
                              Merge
                            </button>
                          )}
                          {edge.state === 'suggested' ? (
                            <>
                              <button
                                type="button"
                                className="entity-links-btn entity-links-btn--primary"
                                disabled={busyId === edge.id}
                                onClick={() => void handleEdgeReview(edge.id, 'accept')}
                              >
                                Accept
                              </button>
                              <button
                                type="button"
                                className="entity-links-btn"
                                disabled={busyId === edge.id}
                                onClick={() => void handleEdgeReview(edge.id, 'dismiss')}
                              >
                                Dismiss
                              </button>
                            </>
                          ) : edge.origin === 'agent_auto' ? (
                            <button
                              type="button"
                              className="entity-links-btn"
                              disabled={busyId === edge.id}
                              onClick={() => void handleEdgeReview(edge.id, 'undo')}
                            >
                              Undo
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {attributes.length > 0 && (
              <section className="entity-links-modal-group" aria-label="Entity attributes">
                <h4 className="entity-links-modal-heading">Attributes ({attributes.length})</h4>
                <ul className="entity-links-list">
                  {attributes.map((attr) => (
                    <li key={attr.id} className="entity-links-row">
                      <div className="entity-links-row-main">
                        <span className="entity-links-row-label">
                          {attr.attr_key}: {String(attr.value)}
                        </span>
                        {attr.reason && <span className="entity-links-row-meta">{attr.reason}</span>}
                      </div>
                      <div className="entity-links-actions">
                        {attr.state === 'suggested' ? (
                          <>
                            <button
                              type="button"
                              className="entity-links-btn entity-links-btn--primary"
                              disabled={busyId === attr.id}
                              onClick={() => void handleAttrReview(attr.id, 'accept')}
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              className="entity-links-btn"
                              disabled={busyId === attr.id}
                              onClick={() => void handleAttrReview(attr.id, 'dismiss')}
                            >
                              Dismiss
                            </button>
                          </>
                        ) : attr.origin === 'agent_auto' ? (
                          <button
                            type="button"
                            className="entity-links-btn"
                            disabled={busyId === attr.id}
                            onClick={() => void handleAttrReview(attr.id, 'undo')}
                          >
                            Undo
                          </button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {relatedWork.length > 0 && (
              <section className="entity-links-modal-group" aria-label="Overlapping work in other sessions">
                <h4 className="entity-links-modal-heading">
                  Overlapping work in other sessions ({relatedWork.length})
                </h4>
                <ul className="entity-links-list">
                  {relatedWork.map((item) => {
                    const canOpen = isNavigableTarget(item);
                    const ownerCtx = item.entity_type === 'checklist_item'
                      ? formatOwnerContext(item.owner_task_title, item.owner_session_id)
                      : '';
                    return (
                      <li key={item.id} className="entity-links-row">
                        <div className="entity-links-row-main">
                          {canOpen ? (
                            <button
                              type="button"
                              className="entity-links-row-link"
                              onClick={() => handleOpenTarget(item)}
                            >
                              {item.display_name}
                            </button>
                          ) : (
                            <span className="entity-links-row-label">{item.display_name}</span>
                          )}
                          <span className="entity-links-row-meta">
                            {ownerCtx ? `${ownerCtx} · ` : ''}
                            {formatType(item.entity_type)} &middot; {formatType(item.work_state ?? 'linked')}
                            {item.waiting_on_user ? ' · waiting on you' : ''}
                          </span>
                        </div>
                        {canOpen && (
                          <div className="entity-links-actions">
                            <button
                              type="button"
                              className="entity-links-btn"
                              onClick={() => handleOpenTarget(item)}
                            >
                              Open
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {annotations.length > 0 && (
              <section className="entity-links-modal-group" aria-label="Cross-session annotations">
                <h4 className="entity-links-modal-heading">
                  Cross-session annotations ({annotations.length})
                </h4>
                <ul className="entity-links-list">
                  {annotations.map((ann) => (
                    <li key={ann.id} className="entity-links-row">
                      <div className="entity-links-row-main">
                        <span className="entity-links-row-label">{ann.from_display_name}</span>
                        <span className="entity-links-row-meta">{ann.reason}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </BasilModalDialog>
      )}

      <EntityMergeDialog
        sourceEntity={mergeSource}
        onClose={() => setMergeSource(null)}
        onMerged={() => void refreshTaskGraphContext(rootTaskId)}
      />
    </>
  );
}
