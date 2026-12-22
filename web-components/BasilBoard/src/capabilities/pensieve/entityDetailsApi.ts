import { getApiBaseUrl } from '../../services/api';

export type EntityDetailKind = 'datetime' | 'number' | 'text' | 'boolean';

export interface EntityDetailField {
  key: string;
  label: string;
  value: string | number | boolean;
  kind: EntityDetailKind;
}

export interface EntityDetailAttribute {
  key: string;
  label: string;
  value: string | number | boolean;
  value_type: string;
}

export interface EntityDetailOwnerTask {
  id: string;
  /** The graph entity that stands for the task, when there is one, so the inspector can jump to it. */
  entity_id: string | null;
  title: string;
  status: string;
  is_open: boolean;
  created_at: string | null;
  last_activity_at: string | null;
  archived: boolean;
}

export interface EntityDetails {
  entity_id: string;
  entity_type: string;
  display_name: string;
  fields: EntityDetailField[];
  attributes: EntityDetailAttribute[];
  owner_task: EntityDetailOwnerTask | null;
}

/** Everything stored about one entity, resolved from its base record. Returns null when the entity is gone or the call fails, so the inspector simply shows no details. */
export async function fetchEntityDetails(entityId: string, signal?: AbortSignal): Promise<EntityDetails | null> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/entities/${encodeURIComponent(entityId)}/details`, { signal });
    if (!response.ok) return null;
    return (await response.json()) as EntityDetails;
  } catch {
    return null;
  }
}
