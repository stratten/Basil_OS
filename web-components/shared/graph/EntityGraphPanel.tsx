import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchRecordGraphContext,
  isNavigableGraphTarget,
  navigateGraphEntity,
  reviewGraphAttribute,
  reviewGraphEdge,
} from './entityGraphApi';
import EntityAttributeEditor from './EntityAttributeEditor';
import EntityLinkEditorPopover from './EntityLinkEditorPopover';
import EntityMergeDialog from './EntityMergeDialog';
import {
  MERGEABLE_ENTITY_TYPES,
  type GraphEntity,
  type GraphNavigationAdapter,
  type RecordGraphContext,
} from './types';
import './entity-graph-panel.css';

export interface EntityGraphPanelProps {
  entityType: 'agent_task' | 'todo' | 'meeting' | 'conversation' | 'contact' | 'checklist_item';
  sourceRecordId: string | null | undefined;
  navigation?: GraphNavigationAdapter;
  compact?: boolean;
  defaultExpanded?: boolean;
  /** When true and no links/attributes exist yet, renders a slim single-line trigger instead of an empty bordered box. */
  quietWhenEmpty?: boolean;
  /** Removes outer card frame when rendered inside BasilModalDialog. */
  embeddedInModal?: boolean;
  refreshToken?: number;
  title?: string;
}

function formatType(value: string): string {
  return value.replace(/_/g, ' ');
}

export default function EntityGraphPanel({
  entityType,
  sourceRecordId,
  navigation,
  compact = false,
  defaultExpanded,
  quietWhenEmpty = false,
  embeddedInModal = false,
  refreshToken = 0,
  title = 'Linked Work & Entities',
}: EntityGraphPanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded ?? !compact);
  const [quietOpened, setQuietOpened] = useState(false);
  const [context, setContext] = useState<RecordGraphContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  const [showAttrEditor, setShowAttrEditor] = useState(false);
  const [mergeSource, setMergeSource] = useState<GraphEntity | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!sourceRecordId) {
      setContext(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await fetchRecordGraphContext(entityType, sourceRecordId);
      setContext(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load linked entities.');
    } finally {
      setLoading(false);
    }
  }, [entityType, sourceRecordId]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const entityId = context?.entity?.id;
  const neighbors = context?.neighborhood?.neighbors ?? {};
  const edges = context?.neighborhood?.edges ?? [];
  const attributes = context?.neighborhood?.attributes ?? [];
  const relatedWork = context?.related_work ?? [];
  const incomingAnnotations = context?.incoming_annotations ?? [];

  const suggestedEdges = useMemo(() => edges.filter((e) => e.state === 'suggested'), [edges]);
  const activeEdges = useMemo(() => edges.filter((e) => e.state === 'active'), [edges]);
  const totalCount = edges.length + attributes.length + relatedWork.length + incomingAnnotations.length;

  const handleReviewEdge = async (edgeId: string, action: 'undo' | 'accept' | 'dismiss') => {
    setBusyId(edgeId);
    try {
      await reviewGraphEdge(edgeId, action);
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewAttr = async (attributeId: string, action: 'undo' | 'accept' | 'dismiss') => {
    setBusyId(attributeId);
    try {
      await reviewGraphAttribute(attributeId, action);
      await load();
    } finally {
      setBusyId(null);
    }
  };

  if (!sourceRecordId) return null;

  if (
    quietWhenEmpty &&
    !embeddedInModal &&
    !quietOpened &&
    !loading &&
    !error &&
    totalCount === 0 &&
    !showLinkEditor &&
    !showAttrEditor
  ) {
    return (
      <div className="shared-graph-quiet-row">
        <button
          type="button"
          className="shared-graph-quiet-trigger"
          onClick={() => {
            setQuietOpened(true);
            setExpanded(true);
            setShowLinkEditor(true);
          }}
        >
          + Link work or entity
        </button>
      </div>
    );
  }

  return (
    <section
      className={[
        'shared-graph-panel',
        compact ? 'shared-graph-panel--compact' : '',
        embeddedInModal ? 'shared-graph-panel--modal' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={title}
    >
      <header className="shared-graph-panel__header">
        <button
          type="button"
          className="shared-graph-panel__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="shared-graph-panel__title">{title}</span>
          <span className="shared-graph-panel__count">{totalCount}</span>
          {suggestedEdges.length > 0 && (
            <span className="shared-graph-badge shared-graph-badge--suggested">
              {suggestedEdges.length} suggested
            </span>
          )}
        </button>
        <div className="shared-graph-panel__actions">
          <button
            type="button"
            className="shared-graph-btn"
            onClick={() => {
              setExpanded(true);
              setShowLinkEditor((prev) => !prev);
              setShowAttrEditor(false);
            }}
          >
            + Link
          </button>
          <button
            type="button"
            className="shared-graph-btn"
            onClick={() => {
              setExpanded(true);
              setShowAttrEditor((prev) => !prev);
              setShowLinkEditor(false);
            }}
          >
            Attributes
          </button>
        </div>
      </header>

      {expanded && (
        <div className="shared-graph-panel__body">
          {error && <p className="shared-graph-error" role="alert">{error}</p>}
          {loading && !context && <p className="shared-graph-empty">Loading links...</p>}

          {showLinkEditor && entityId && (
            <EntityLinkEditorPopover
              sourceEntityId={entityId}
              onLinked={() => void load()}
              onClose={() => setShowLinkEditor(false)}
            />
          )}

          {showAttrEditor && entityId && (
            <EntityAttributeEditor
              entityId={entityId}
              attributes={attributes}
              onUpdated={() => void load()}
              onClose={() => setShowAttrEditor(false)}
            />
          )}

          {suggestedEdges.length > 0 && (
            <div className="shared-graph-section">
              <h4 className="shared-graph-section__heading">Suggested links &amp; proposals</h4>
              <ul className="shared-graph-list">
                {suggestedEdges.map((edge) => {
                  const otherId = edge.from_entity_id === entityId ? edge.to_entity_id : edge.from_entity_id;
                  const other = neighbors[otherId];
                  const isDuplicate = edge.edge_type === 'duplicates';
                  return (
                    <li key={edge.id} className="shared-graph-row">
                      <div className="shared-graph-row__main">
                        <span className="shared-graph-row__name">{other?.display_name ?? otherId}</span>
                        <span className="shared-graph-row__meta">
                          {formatType(other?.entity_type ?? 'entity')} · {formatType(edge.edge_type)}
                          {isDuplicate ? ' · Accepting shares canonical item' : ''}
                          {edge.reason ? ` · ${edge.reason}` : ''}
                        </span>
                      </div>
                      <div className="shared-graph-row__btns">
                        <button
                          type="button"
                          className="shared-graph-btn shared-graph-btn--primary"
                          disabled={busyId === edge.id}
                          onClick={() => void handleReviewEdge(edge.id, 'accept')}
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          className="shared-graph-btn"
                          disabled={busyId === edge.id}
                          onClick={() => void handleReviewEdge(edge.id, 'dismiss')}
                        >
                          Dismiss
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {activeEdges.length > 0 && (
            <div className="shared-graph-section">
              <h4 className="shared-graph-section__heading">Linked entities</h4>
              <ul className="shared-graph-list">
                {activeEdges.map((edge) => {
                  const otherId = edge.from_entity_id === entityId ? edge.to_entity_id : edge.from_entity_id;
                  const other = neighbors[otherId];
                  const navigable = isNavigableGraphTarget(other, navigation);
                  const canMerge = Boolean(other && MERGEABLE_ENTITY_TYPES.has(other.entity_type));
                  return (
                    <li key={edge.id} className="shared-graph-row">
                      <div className="shared-graph-row__main">
                        {navigable && other ? (
                          <button
                            type="button"
                            className="shared-graph-link-btn"
                            onClick={() => navigateGraphEntity(other, navigation)}
                          >
                            {other.display_name}
                          </button>
                        ) : (
                          <span className="shared-graph-row__name">{other?.display_name ?? otherId}</span>
                        )}
                        <span className="shared-graph-row__meta">
                          {formatType(other?.entity_type ?? 'entity')} · {formatType(edge.edge_type)}
                        </span>
                      </div>
                      <div className="shared-graph-row__btns">
                        {canMerge && other && (
                          <button
                            type="button"
                            className="shared-graph-btn"
                            onClick={() => setMergeSource(other)}
                          >
                            Merge
                          </button>
                        )}
                        {edge.origin !== 'system' && (
                          <button
                            type="button"
                            className="shared-graph-btn"
                            disabled={busyId === edge.id}
                            onClick={() => void handleReviewEdge(edge.id, 'undo')}
                          >
                            Undo
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {attributes.length > 0 && (
            <div className="shared-graph-section">
              <h4 className="shared-graph-section__heading">Attributes</h4>
              <ul className="shared-graph-list">
                {attributes.map((attr) => (
                  <li key={attr.id} className="shared-graph-row">
                    <div className="shared-graph-row__main">
                      <span className="shared-graph-row__name">
                        {attr.attr_key}: {String(attr.value)}
                      </span>
                      <span className="shared-graph-row__meta">
                        {attr.state === 'suggested' ? 'Suggested' : formatType(attr.origin)}
                      </span>
                    </div>
                    <div className="shared-graph-row__btns">
                      {attr.state === 'suggested' ? (
                        <>
                          <button
                            type="button"
                            className="shared-graph-btn shared-graph-btn--primary"
                            disabled={busyId === attr.id}
                            onClick={() => void handleReviewAttr(attr.id, 'accept')}
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            className="shared-graph-btn"
                            disabled={busyId === attr.id}
                            onClick={() => void handleReviewAttr(attr.id, 'dismiss')}
                          >
                            Dismiss
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="shared-graph-btn"
                          disabled={busyId === attr.id}
                          onClick={() => void handleReviewAttr(attr.id, 'undo')}
                        >
                          Undo
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {incomingAnnotations.length > 0 && (
            <div className="shared-graph-section">
              <h4 className="shared-graph-section__heading">Linked Context</h4>
              <ul className="shared-graph-list">
                {incomingAnnotations.map((ann) => (
                  <li key={ann.id} className="shared-graph-row">
                    <div className="shared-graph-row__main">
                      <span className="shared-graph-row__name">{ann.reason}</span>
                      <span className="shared-graph-row__meta">
                        From {ann.from_display_name}
                      </span>
                    </div>
                    {ann.from_root_task_id && navigation?.openTask && (
                      <button
                        type="button"
                        className="shared-graph-btn"
                        onClick={() => navigation.openTask!(ann.from_root_task_id!)}
                      >
                        Open
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {relatedWork.length > 0 && (
            <div className="shared-graph-section">
              <h4 className="shared-graph-section__heading">Related work</h4>
              <ul className="shared-graph-list">
                {relatedWork.slice(0, 8).map((item) => {
                  const navigable = isNavigableGraphTarget(item, navigation);
                  return (
                    <li key={item.id} className="shared-graph-row">
                      <div className="shared-graph-row__main">
                        {navigable ? (
                          <button
                            type="button"
                            className="shared-graph-link-btn"
                            onClick={() => navigateGraphEntity(item, navigation)}
                          >
                            {item.display_name}
                          </button>
                        ) : (
                          <span className="shared-graph-row__name">{item.display_name}</span>
                        )}
                        <span className="shared-graph-row__meta">
                          {formatType(item.entity_type)}
                          {item.work_state ? ` · ${formatType(item.work_state)}` : ''}
                          {item.waiting_on_user ? ' · Needs input' : ''}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {totalCount === 0 && !loading && !showLinkEditor && !showAttrEditor && (
            <p className="shared-graph-empty">No linked entities yet. Click &ldquo;+ Link&rdquo; to connect a client, project, or related work.</p>
          )}
        </div>
      )}

      <EntityMergeDialog
        sourceEntity={mergeSource}
        onClose={() => setMergeSource(null)}
        onMerged={() => void load()}
      />
    </section>
  );
}
