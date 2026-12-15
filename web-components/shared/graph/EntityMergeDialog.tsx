import { useEffect, useState } from 'react';
import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog';
import { mergeGraphEntities, searchGraphEntities } from './entityGraphApi';
import type { EntityMergeResult, GraphEntity } from './types';
import { MERGEABLE_ENTITY_TYPES } from './types';

export interface EntityMergeDialogProps {
  sourceEntity: GraphEntity | null;
  onClose: () => void;
  onMerged: (result: EntityMergeResult) => void;
}

export default function EntityMergeDialog({
  sourceEntity,
  onClose,
  onMerged,
}: EntityMergeDialogProps) {
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<GraphEntity[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<GraphEntity | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sourceEntity) return;
    setQuery('');
    setSelectedTarget(null);
    setError(null);
  }, [sourceEntity?.id]);

  useEffect(() => {
    if (!sourceEntity) return;
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      searchGraphEntities(query, Array.from(MERGEABLE_ENTITY_TYPES), 20)
        .then((items) => {
          if (active) {
            setCandidates(
              items.filter(
                (item) => item.id !== sourceEntity.id && item.status === 'active',
              ),
            );
          }
        })
        .catch(() => {
          if (active) setCandidates([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, sourceEntity]);

  if (!sourceEntity) return null;

  const handleConfirmMerge = async () => {
    if (!selectedTarget) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await mergeGraphEntities(sourceEntity.id, selectedTarget.id);
      onMerged(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Entity merge failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BasilModalDialog
      title={`Merge "${sourceEntity.display_name}"`}
      onClose={onClose}
      size="default"
      testId="entity-merge-modal"
    >
      <div className="shared-graph-merge-modal__content">
        <p className="shared-graph-merge-modal__sub">
          Merge <strong>{sourceEntity.display_name}</strong> ({sourceEntity.entity_type.replace(/_/g, ' ')}) into a canonical target. All aliases, links, and non-colliding attributes will transfer to the kept target.
        </p>

        <input
          type="text"
          className="shared-graph-input"
          placeholder="Search target entity to keep..."
          aria-label="Search target entity"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={submitting}
        />

        {error && <p className="shared-graph-error" role="alert">{error}</p>}

        <div className="shared-graph-search-results">
          {loading && candidates.length === 0 ? (
            <p className="shared-graph-empty">Searching...</p>
          ) : candidates.length === 0 ? (
            <p className="shared-graph-empty">No other mergeable entities found.</p>
          ) : (
            <ul className="shared-graph-list">
              {candidates.map((cand) => {
                const isSelected = selectedTarget?.id === cand.id;
                return (
                  <li
                    key={cand.id}
                    className={`shared-graph-row${isSelected ? ' is-selected' : ''}`}
                  >
                    <div className="shared-graph-row__main">
                      <span className="shared-graph-row__name">{cand.display_name}</span>
                      <span className="shared-graph-row__meta">{cand.entity_type.replace(/_/g, ' ')}</span>
                    </div>
                    <button
                      type="button"
                      className={`shared-graph-btn${isSelected ? ' shared-graph-btn--primary' : ''}`}
                      disabled={submitting}
                      onClick={() => setSelectedTarget(cand)}
                    >
                      {isSelected ? 'Selected' : 'Select'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="shared-graph-merge-modal__footer">
          <button type="button" className="shared-graph-btn" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button
            type="button"
            className="shared-graph-btn shared-graph-btn--primary"
            disabled={!selectedTarget || submitting}
            onClick={() => void handleConfirmMerge()}
          >
            {submitting
              ? 'Merging...'
              : selectedTarget
                ? `Merge into "${selectedTarget.display_name}"`
                : 'Select a target'}
          </button>
        </footer>
      </div>
    </BasilModalDialog>
  );
}
