import { useEffect, useState } from 'react';
import TokenizedSelect from '../inputs/TokenizedSelect';
import { createGraphEdge, listEntityTypeDefinitions, resolveGraphEntity, searchGraphEntities } from './entityGraphApi';
import type { GraphEntity } from './types';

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
  // The types a new entity can be created as come from the user's own entity types, never from a fixed list: the backend refuses any type that is not defined and active.
  const [createTypeOptions, setCreateTypeOptions] = useState<Array<{ value: string; label: string }> | null>(null);
  const [newEntityType, setNewEntityType] = useState('');
  const [reason, setReason] = useState('');
  const [results, setResults] = useState<GraphEntity[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listEntityTypeDefinitions()
      .then((definitions) => {
        if (!active) return;
        // Conceptual types (people, clients, topics, and the like) can be created by name. App records such as to-dos and meetings are made by the app itself.
        const options = definitions
          .filter((definition) => definition.is_hub && definition.status !== 'archived')
          .map((definition) => ({ value: definition.type_key, label: definition.label }));
        setCreateTypeOptions(options);
        setNewEntityType((current) => (options.some((option) => option.value === current) ? current : (options[0]?.value ?? '')));
      })
      .catch(() => {
        if (active) setCreateTypeOptions([]);
      });
    return () => {
      active = false;
    };
  }, []);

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
    if (!cleanName || !newEntityType) return;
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
            options={createTypeOptions ?? []}
            onValueChange={setNewEntityType}
            disabled={submitting || !createTypeOptions || createTypeOptions.length === 0}
          />
          <button
            type="button"
            className="shared-graph-btn shared-graph-btn--primary"
            disabled={submitting || !newEntityType}
            onClick={() => void handleCreateAndLink()}
          >
            Create &amp; Link &ldquo;{query.trim()}&rdquo;
          </button>
        </div>
      )}

      {query.trim().length >= 2 && createTypeOptions !== null && createTypeOptions.length === 0 && (
        <p className="shared-graph-empty">There are no entity types to create this as. Define one first, or link to an existing entity below.</p>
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
