import { useCallback, useEffect, useState } from 'react';
import { useDateDisplayPreferences } from '../format/dateDisplayStore';
import { formatBackendTimestampForDisplay } from '../format/timestampDisplay';
import { listRemovedEntities, restoreEntityToPensieve, type RemovedEntity } from './entityGraphApi';
import './removed-entities-panel.css';

export interface RemovedEntitiesPanelProps {
  /** Only items of this entity type are listed. */
  entityType: string;
  /** Singular, lowercase name for the heading, for example "client". */
  typeLabel: string;
  /** An item was restored, so the host reloads whatever it shows. */
  onRestored?: () => void;
}

/** The items of one type that were removed from Pensieve, each with a Restore button. It draws nothing when there are none, so a type that was never pruned shows no extra section. */
export default function RemovedEntitiesPanel({ entityType, typeLabel, onRestored }: RemovedEntitiesPanelProps) {
  const dateDisplay = useDateDisplayPreferences();
  const [items, setItems] = useState<RemovedEntity[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const all = await listRemovedEntities();
      setItems(all.filter(entity => entity.entity_type === entityType));
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not load the removed items.');
    }
  }, [entityType]);

  useEffect(() => {
    setItems([]);
    void load();
  }, [load]);

  if (items.length === 0 && !error) return null;

  const restore = async (entityId: string) => {
    if (busyId) return;
    setBusyId(entityId);
    setError(null);
    try {
      await restoreEntityToPensieve(entityId);
      await load();
      onRestored?.();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not restore this item.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="removed-entities" aria-label={`Removed ${typeLabel} items`}>
      <h4 className="removed-entities__title">Removed from Pensieve</h4>
      <p className="removed-entities__hint">Hidden from every view. Basil does not bring them back until you restore them.</p>
      <ul className="removed-entities__list">
        {items.map(entity => (
          <li key={entity.entity_id} className="removed-entities__row">
            <span className="removed-entities__name">{entity.display_name}</span>
            {entity.removed_at && (
              <span className="removed-entities__when">{formatBackendTimestampForDisplay(entity.removed_at, dateDisplay)}</span>
            )}
            <button
              type="button"
              className="removed-entities__restore"
              disabled={busyId !== null}
              aria-label={`Restore ${entity.display_name}`}
              onClick={() => void restore(entity.entity_id)}
            >
              {busyId === entity.entity_id ? 'Restoring...' : 'Restore'}
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="removed-entities__error" role="alert">{error}</p>}
    </section>
  );
}
