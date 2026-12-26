import { getSharedGraphApiBaseUrl } from './entityGraphApi';

export type EntityDetailKind = 'datetime' | 'date' | 'number' | 'text' | 'boolean';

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

export type EditableFieldKind = 'text' | 'multiline' | 'select' | 'boolean' | 'datetime' | 'date' | 'list';

export interface EditableFieldOption {
  value: string;
  label: string;
}

/** One field the owner may change, with its full unclipped current value. The edit is sent to the record's own domain endpoint, never to a graph route. */
export interface EditableField {
  key: string;
  label: string;
  kind: EditableFieldKind;
  value: string | boolean | string[];
  max_length: number | null;
  options: EditableFieldOption[] | null;
}

/** What sits behind the entity. `revision` is the revision a domain edit must send back as `expected_revision`. */
export interface EntityDetailRecord {
  graph_native: boolean;
  source_table: string | null;
  source_record_id: string | null;
  revision: number | null;
  archived: boolean;
  root_task_id: string | null;
  removed_from_graph: boolean;
  aliases_editable: boolean;
}

/** The full text of an agent task's newest turn that has a result, as the agent wrote it (Markdown intact). The list rows and the graph node carry only a one-line preview. */
export interface EntityDetailLatestResult {
  text: string;
  /** True when the text was cut at the backend's length cap, so the inspector can point to the task window for the rest. */
  truncated: boolean;
  turn_id: string;
  /** 1-based position of the turn in the task's chain. */
  turn_number: number;
  turn_count: number;
  /** False when a newer turn exists but has produced no result text yet, so this is an earlier answer. */
  is_latest_turn: boolean;
  status: string | null;
  timestamp: string | null;
}

/** An entity this one points at through an entity_ref field, keyed by the field. */
export interface EntityDetailReferenceLink {
  key: string;
  entity_id: string;
  display_name: string;
  entity_type: string;
}

export interface EntityDetails {
  entity_id: string;
  entity_type: string;
  display_name: string;
  fields: EntityDetailField[];
  attributes: EntityDetailAttribute[];
  owner_task: EntityDetailOwnerTask | null;
  /** The three keys below are absent only when an older backend answers. */
  record?: EntityDetailRecord;
  editable_fields?: EditableField[];
  aliases?: string[];
  /** Present only for an agent task that has produced a text result. Absent when an older backend answers. */
  latest_result?: EntityDetailLatestResult | null;
  /** The entities this one points at through entity_ref fields. Absent when an older backend answers. */
  reference_links?: EntityDetailReferenceLink[];
}

/** Everything stored about one entity, resolved from its base record. Returns null when the entity is gone or the call fails, so the inspector simply shows no details. */
export async function fetchEntityDetails(entityId: string, signal?: AbortSignal): Promise<EntityDetails | null> {
  try {
    const response = await fetch(`${getSharedGraphApiBaseUrl()}/api/v1/graph/entities/${encodeURIComponent(entityId)}/details`, { signal });
    if (!response.ok) return null;
    return (await response.json()) as EntityDetails;
  } catch {
    return null;
  }
}
