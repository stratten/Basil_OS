import { useEffect, useState } from 'react';
import TokenizedSelect from '../inputs/TokenizedSelect';
import { createGraphEdge, resolveGraphEntity, searchGraphEntities } from './entityGraphApi';
import type { GraphEntity } from './types';

const CREATE_ENTITY_TYPES = [
  { value: 'topic', label: 'Topic' },
  { value: 'project', label: 'Project' },
  { value: 'contact', label: 'Contact' },
  { value: 'initiative', label: 'Initiative' },
  { value: 'matter', label: 'Matter' },
  { value: 'account', label: 'Account' },
];

const EDGE_TYPE_OPTIONS = [
  { value: 'relates_to', label: 'Relates to' },
  { value: 'belongs_to', label: 'Belongs to' },
  { value: 'depends_on', label: 'Depends on' },
  { value: 'blocks', label: 'Blocks' },
  { value: 'derived_from', label: 'Derived from' },
  { value: 'mentions', label: 'Mentions' },
];

export interface EntityLinkEditorPopoverProps {
  sourceEntityId: string;
  onLinked: () => void;
  onClose: () => void;
}

export default function EntityLinkEditorPopover({
  sourceEntityId,
  onLinked,
  onClose,
}: EntityLinkEditorPopoverProps) {
  const [query, setQuery] = useState('');
  const [edgeType, setEdgeType] = useState('relates_to');
  const [newEntityType, setNewEntityType] = useState('project');
  const [reason, setReason] = useState('');
  const [results, setResults] = useState<GraphEntity[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      searchGraphEntities(query, undefined, 14)
        .then((entities) => {
          if (active) {
            setResults(entities.filter((ent) => ent.id !== sourceEntityId && ent.status === 'active'));
          }
        })
        .catch(() => {
          if (active) setResults([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, sourceEntityId]);

  const handleLinkExisting = async (target: GraphEntity) => {
    setSubmitting(true);
    setError(null);
    try {
      await createGraphEdge({
        from_entity_id: sourceEntityId,
        to_entity_id: target.id,
        edge_type: edgeType,
        reason: reason.trim(),
      });
      onLinked();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create link.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateAndLink = async () => {
    const cleanName = query.trim();
    if (!cleanName) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await resolveGraphEntity({
        entity_type: newEntityType,
        display_name: cleanName,
      });
      await createGraphEdge({
        from_entity_id: sourceEntityId,
        to_entity_id: created.id,
        edge_type: edgeType,
        reason: reason.trim(),
      });
      onLinked();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create and link entity.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="shared-graph-editor" role="region" aria-label="Link entity">
      <div className="shared-graph-editor__header">
        <span className="shared-graph-editor__title">Link to entity</span>
        <button type="button" className="shared-graph-btn" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="shared-graph-editor__controls">
        <input
          type="text"
          className="shared-graph-input"
          placeholder="Search or type new entity name..."
          aria-label="Search or type new entity name"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={submitting}
        />
        <TokenizedSelect
          ariaLabel="Relationship type"
          className="shared-graph-select-trigger"
          value={edgeType}
          options={EDGE_TYPE_OPTIONS}
          onValueChange={setEdgeType}
          disabled={submitting}
        />
      </div>

      <input
        type="text"
        className="shared-graph-input"
        placeholder="Optional reason or context note..."
        aria-label="Link reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        disabled={submitting}
      />

      {error && <p className="shared-graph-error" role="alert">{error}</p>}

      {query.trim().length >= 2 && (
        <div className="shared-graph-create-row">
          <TokenizedSelect
            ariaLabel="New entity type"
            className="shared-graph-select-trigger"
            value={newEntityType}
            options={CREATE_ENTITY_TYPES}
            onValueChange={setNewEntityType}
            disabled={submitting}
          />
          <button
            type="button"
            className="shared-graph-btn shared-graph-btn--primary"
            disabled={submitting}
            onClick={() => void handleCreateAndLink()}
          >
            Create &amp; Link &ldquo;{query.trim()}&rdquo;
          </button>
        </div>
      )}

      <div className="shared-graph-search-results">
        {loading && results.length === 0 ? (
          <p className="shared-graph-empty">Searching entities...</p>
        ) : results.length === 0 ? (
          <p className="shared-graph-empty">No matching entities found.</p>
        ) : (
          <ul className="shared-graph-list">
            {results.map((ent) => (
              <li key={ent.id} className="shared-graph-row">
                <div className="shared-graph-row__main">
                  <span className="shared-graph-row__name">{ent.display_name}</span>
                  <span className="shared-graph-row__meta">{ent.entity_type.replace(/_/g, ' ')}</span>
                </div>
                <button
                  type="button"
                  className="shared-graph-btn shared-graph-btn--primary"
                  disabled={submitting}
                  onClick={() => void handleLinkExisting(ent)}
                >
                  Link
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
