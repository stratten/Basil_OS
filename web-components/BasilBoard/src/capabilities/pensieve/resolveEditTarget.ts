import { fetchEntityDetails } from './entityDetailsApi';
import type { EditTarget } from './recordEditAdapters';

/** Loads the record behind an entity fresh, so an edit, an archive, or a delete is made against the current revision and not one that was loaded minutes ago. */
export async function resolveEditTarget(entityId: string): Promise<EditTarget> {
  const details = await fetchEntityDetails(entityId);
  if (!details || !details.record) throw new Error('Could not load this item. Try again in a moment.');
  return { entityId, entityType: details.entity_type, displayName: details.display_name, record: details.record };
}
