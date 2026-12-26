import type {
  AttributeDefinition,
  BulkEntityUpsertItem,
  BulkEntityUpsertResult,
  EntityMergeResult,
  EntityRecord,
  EntityRecordsPage,
  EntityTypeDefinition,
  GraphAttribute,
  GraphEdge,
  GraphEntity,
  GraphNavigationAdapter,
  HistoricalRelinkProgress,
  NavigableGraphTarget,
  RecordGraphContext,
  ScopedSweepResult,
} from './types';

let sharedBaseUrl = 'http://127.0.0.1:8000';

export function setSharedGraphApiBaseUrl(url: string): void {
  if (url && url.trim()) {
    sharedBaseUrl = url.replace(/\/+$/, '');
  }
}

export function getSharedGraphApiBaseUrl(): string {
  const globalOverride = (globalThis as { __BASIL_BACKEND_URL__?: string }).__BASIL_BACKEND_URL__;
  if (typeof globalOverride === 'string' && globalOverride.trim()) {
    return globalOverride.replace(/\/+$/, '');
  }
  return sharedBaseUrl;
}

async function graphRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${getSharedGraphApiBaseUrl()}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    let detail = `Graph request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { detail?: string };
      if (payload?.detail) detail = payload.detail;
    } catch {
      // keep status fallback
    }
    throw new Error(detail);
  }
  return (await response.json()) as T;
}

export async function fetchRecordGraphContext(
  entityType: string,
  sourceRecordId: string,
): Promise<RecordGraphContext> {
  return graphRequest<RecordGraphContext>(
    'GET',
    `/api/v1/graph/records/${encodeURIComponent(entityType)}/${encodeURIComponent(sourceRecordId)}/context`,
  );
}

export async function searchGraphEntities(
  query: string,
  entityTypes?: string[],
  limit = 25,
): Promise<GraphEntity[]> {
  const params = new URLSearchParams();
  if (query.trim()) params.set('query', query.trim());
  params.set('limit', String(limit));
  for (const etype of entityTypes ?? []) {
    params.append('entity_type', etype);
  }
  const data = await graphRequest<{ entities: GraphEntity[] }>(
    'GET',
    `/api/v1/graph/entities?${params.toString()}`,
  );
  return data.entities ?? [];
}

export async function resolveGraphEntity(input: {
  entity_type: string;
  display_name?: string;
  source_record_id?: string;
  canonical_key?: string;
  summary?: string;
}): Promise<GraphEntity> {
  const data = await graphRequest<{ entity: GraphEntity }>('POST', '/api/v1/graph/entities/resolve', input);
  return data.entity;
}

export async function createGraphEdge(input: {
  from_entity_id: string;
  to_entity_id: string;
  edge_type: string;
  role?: string;
  suggested?: boolean;
  reason?: string;
}): Promise<GraphEdge> {
  const data = await graphRequest<{ edge: GraphEdge }>('POST', '/api/v1/graph/edges', input);
  return data.edge;
}

export async function reviewGraphEdge(
  edgeId: string,
  action: 'undo' | 'accept' | 'dismiss',
): Promise<GraphEdge> {
  const data = await graphRequest<{ edge: GraphEdge }>(
    'POST',
    `/api/v1/graph/edges/${encodeURIComponent(edgeId)}/review`,
    { action },
  );
  return data.edge;
}

export async function setGraphEntityAttribute(
  entityId: string,
  input: {
    attr_key: string;
    value: unknown;
    value_type?: string;
    reason?: string;
  },
): Promise<GraphAttribute | Record<string, unknown>> {
  const data = await graphRequest<{ result: GraphAttribute | Record<string, unknown> }>(
    'POST',
    `/api/v1/graph/entities/${encodeURIComponent(entityId)}/attributes`,
    input,
  );
  return data.result;
}

export async function reviewGraphAttribute(
  attributeId: string,
  action: 'undo' | 'accept' | 'dismiss',
): Promise<GraphAttribute> {
  const data = await graphRequest<{ attribute: GraphAttribute }>(
    'POST',
    `/api/v1/graph/attributes/${encodeURIComponent(attributeId)}/review`,
    { action },
  );
  return data.attribute;
}

export async function mergeGraphEntities(
  sourceEntityId: string,
  targetEntityId: string,
): Promise<EntityMergeResult> {
  return graphRequest<EntityMergeResult>(
    'POST',
    `/api/v1/graph/entities/${encodeURIComponent(sourceEntityId)}/merge`,
    { target_entity_id: targetEntityId },
  );
}

export async function startHistoricalGraphRelink(
  maxRecords = 100,
): Promise<{ started: boolean; already_running: boolean; progress: HistoricalRelinkProgress }> {
  return graphRequest(
    'POST',
    `/api/v1/graph/work/relink-history?max_records=${encodeURIComponent(String(maxRecords))}`,
  );
}

export async function fetchHistoricalGraphRelinkProgress(): Promise<HistoricalRelinkProgress> {
  const data = await graphRequest<{ progress: HistoricalRelinkProgress }>(
    'GET',
    '/api/v1/graph/work/relink-history/progress',
  );
  return data.progress;
}

export async function cancelHistoricalGraphRelink(): Promise<{
  canceled: boolean;
  progress: HistoricalRelinkProgress;
}> {
  return graphRequest('POST', '/api/v1/graph/work/relink-history/cancel');
}

export async function listEntityTypeDefinitions(includeArchived = false): Promise<EntityTypeDefinition[]> {
  const qs = includeArchived ? '?include_archived=true' : '';
  const data = await graphRequest<{ entity_types?: EntityTypeDefinition[] }>('GET', `/api/v1/graph/entity-types${qs}`);
  return Array.isArray(data.entity_types) ? data.entity_types : [];
}

export async function defineEntityType(input: {
  type_key: string;
  label: string;
  plural_label?: string;
  description?: string;
  icon_hint?: string;
  is_hub?: boolean;
  default_layout?: string;
}): Promise<EntityTypeDefinition> {
  const data = await graphRequest<{ entity_type: EntityTypeDefinition }>('POST', '/api/v1/graph/entity-types', input);
  return data.entity_type;
}

export async function updateEntityType(
  typeKey: string,
  input: {
    label?: string;
    plural_label?: string;
    description?: string;
    icon_hint?: string;
    is_hub?: boolean;
    default_layout?: string;
    status?: 'active' | 'archived';
  },
): Promise<EntityTypeDefinition> {
  const data = await graphRequest<{ entity_type: EntityTypeDefinition }>(
    'PATCH',
    `/api/v1/graph/entity-types/${encodeURIComponent(typeKey)}`,
    input,
  );
  return data.entity_type;
}

export async function deleteGraphEntity(entityId: string): Promise<{
  deleted: boolean;
  entity_id: string;
  entity_type: string;
  display_name: string;
  edges_deleted: number;
}> {
  return graphRequest(
    'DELETE',
    `/api/v1/graph/entities/${encodeURIComponent(entityId)}`,
  );
}

export interface RemovalImpactWarning {
  code: string;
  text: string;
}

/** What a destructive control will do, in the server's words, so every surface warns the same way. `delete_record` removes a record and its graph node; `remove_from_pensieve` only hides a graph-only item and can be restored. */
export interface RemovalImpact {
  entity_id: string | null;
  entity_type: string;
  display_name: string;
  operation: 'delete_record' | 'remove_from_pensieve';
  links: number;
  warnings: RemovalImpactWarning[];
}

export interface RemovedEntity {
  entity_id: string;
  entity_type: string;
  display_name: string;
  summary: string;
  removed_at: string | null;
}

export async function fetchRemovalImpactForEntity(entityId: string): Promise<RemovalImpact> {
  return graphRequest('GET', `/api/v1/graph/entities/${encodeURIComponent(entityId)}/removal-impact`);
}

export async function fetchRemovalImpactForRecord(entityType: string, sourceRecordId: string): Promise<RemovalImpact> {
  return graphRequest(
    'GET',
    `/api/v1/graph/records/${encodeURIComponent(entityType)}/${encodeURIComponent(sourceRecordId)}/removal-impact`,
  );
}

export async function removeEntityFromPensieve(entityId: string): Promise<{
  removed: boolean;
  entity_id: string;
  entity_type: string;
  display_name: string;
  links_hidden: number;
}> {
  return graphRequest('POST', `/api/v1/graph/entities/${encodeURIComponent(entityId)}/remove`, {});
}

export async function restoreEntityToPensieve(entityId: string): Promise<{
  restored: boolean;
  entity_id: string;
  entity_type: string;
  display_name: string;
  links_restored: number;
}> {
  return graphRequest('POST', `/api/v1/graph/entities/${encodeURIComponent(entityId)}/restore`, {});
}

export async function listRemovedEntities(limit = 200): Promise<RemovedEntity[]> {
  const data = await graphRequest<{ entities: RemovedEntity[] }>('GET', `/api/v1/graph/entities/removed?limit=${limit}`);
  return data.entities;
}

export async function updateGraphOnlyEntity(
  entityId: string,
  input: { display_name?: string; summary?: string; add_aliases?: string[]; remove_aliases?: string[] },
): Promise<{ entity_id: string; entity_type: string; display_name: string; summary: string; aliases: string[] }> {
  return graphRequest('PATCH', `/api/v1/graph/entities/${encodeURIComponent(entityId)}`, input);
}

export async function deleteEntityType(
  typeKey: string,
  deleteEntities = true,
): Promise<{
  deleted: boolean;
  type_key: string;
  label: string;
  entities_deleted: number;
  edges_deleted: number;
  attributes_deleted: number;
}> {
  return graphRequest(
    'DELETE',
    `/api/v1/graph/entity-types/${encodeURIComponent(typeKey)}?delete_entities=${deleteEntities ? 'true' : 'false'}`,
  );
}

export async function listAttributeDefinitions(entityType?: string): Promise<AttributeDefinition[]> {
  const qs = entityType ? `?entity_type=${encodeURIComponent(entityType)}` : '';
  const data = await graphRequest<{ definitions?: AttributeDefinition[] }>(
    'GET',
    `/api/v1/graph/attribute-definitions${qs}`,
  );
  return Array.isArray(data.definitions) ? data.definitions : [];
}

export async function defineAttributeDefinition(input: {
  key: string;
  label?: string;
  entity_type?: string | null;
  value_type?: string;
  enum_values?: string[];
  target_entity_type?: string;
  description?: string;
}): Promise<AttributeDefinition> {
  const data = await graphRequest<{ definition: AttributeDefinition }>(
    'POST',
    '/api/v1/graph/attribute-definitions',
    input,
  );
  return data.definition;
}

export interface AttributeValueOption {
  /** The stored value, or the entity id for an entity_ref field. */
  value: string | number | boolean;
  label: string;
  /** How many entities hold this value. */
  count: number;
  /** For an entity_ref field, when the newest item that points at this record last changed. Absent for other fields. */
  recent_at?: string | null;
}

/** The values a field currently holds, with counts, to pick from in a Filters dialog. Limited to entities of the given types when any are given. */
export async function fetchAttributeValues(
  key: string,
  entityTypes?: readonly string[],
): Promise<{ key: string; value_type: string; values: AttributeValueOption[] }> {
  const params = new URLSearchParams({ key });
  for (const entityType of entityTypes ?? []) params.append('entity_types', entityType);
  return graphRequest('GET', `/api/v1/graph/attribute-values?${params.toString()}`);
}

export interface AttributeDefinitionChanges {
  label?: string;
  description?: string;
  enum_values?: string[];
  ui_editable?: boolean;
  ui_filterable?: boolean;
}

/** Changes only the fields sent. The key, type, and scope of a field cannot be changed. */
export async function updateAttributeDefinition(
  definitionId: string,
  changes: AttributeDefinitionChanges,
): Promise<AttributeDefinition> {
  const data = await graphRequest<{ definition: AttributeDefinition }>(
    'PATCH',
    `/api/v1/graph/attribute-definitions/${encodeURIComponent(definitionId)}`,
    changes,
  );
  return data.definition;
}

/** How many entities hold a value or a link under the field, for the delete confirmation. */
export async function fetchAttributeDefinitionUsage(definitionId: string): Promise<{ entity_count: number }> {
  return graphRequest<{ entity_count: number }>(
    'GET',
    `/api/v1/graph/attribute-definitions/${encodeURIComponent(definitionId)}/usage`,
  );
}

/** Clears one field on one entity: the stored value, or for an entity_ref field the link. Safe to repeat. */
export async function deleteGraphEntityAttribute(
  entityId: string,
  attrKey: string,
): Promise<{ values_removed: number; links_removed: number }> {
  return graphRequest<{ values_removed: number; links_removed: number }>(
    'DELETE',
    `/api/v1/graph/entities/${encodeURIComponent(entityId)}/attributes/${encodeURIComponent(attrKey)}`,
  );
}

export async function deleteAttributeDefinition(definitionId: string): Promise<boolean> {
  await graphRequest<{ deleted: boolean }>(
    'DELETE',
    `/api/v1/graph/attribute-definitions/${encodeURIComponent(definitionId)}`,
  );
  return true;
}

export async function sweepEntityLinks(
  entityId: string,
  input: {
    terms?: string[];
    edge_type?: string;
    include_turn_content?: boolean;
    max_candidates?: number;
    score_with_model?: boolean;
  } = {},
): Promise<ScopedSweepResult> {
  return graphRequest<ScopedSweepResult>(
    'POST',
    `/api/v1/graph/entities/${encodeURIComponent(entityId)}/sweep-links`,
    input,
  );
}

export async function bulkResolveEntities(
  items: BulkEntityUpsertItem[],
): Promise<BulkEntityUpsertResult> {
  return graphRequest<BulkEntityUpsertResult>('POST', '/api/v1/graph/entities/bulk-resolve', { items });
}

export function extractHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/https?:\/\/[^\s<>"')\]]+/i);
  return match ? match[0] : null;
}

export function isNavigableGraphTarget(
  target: NavigableGraphTarget | undefined,
  adapter?: GraphNavigationAdapter,
): boolean {
  if (!target || !adapter) return false;
  if (target.entity_type === 'agent_task' && target.source_record_id && adapter.openTask) return true;
  if (target.entity_type === 'checklist_item' && target.owner_session_id && adapter.openTask) return true;
  if (target.entity_type === 'todo' && target.source_record_id && adapter.openTodo) return true;
  if (target.entity_type === 'meeting' && target.source_record_id && adapter.openMeeting) return true;
  if (target.entity_type === 'conversation' && target.source_record_id && adapter.openConversation) return true;
  if (target.entity_type === 'external_record' && adapter.openExternalUrl) {
    const openUrl = typeof target.metadata?.open_url === 'string' ? target.metadata.open_url : null;
    return Boolean(extractHttpUrl(openUrl) || extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name));
  }
  return false;
}

export function navigateGraphEntity(
  target: NavigableGraphTarget | undefined,
  adapter?: GraphNavigationAdapter,
): boolean {
  if (!target || !adapter) return false;
  if (target.entity_type === 'agent_task' && target.source_record_id && adapter.openTask) {
    adapter.openTask(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'checklist_item' && target.owner_session_id && adapter.openTask) {
    adapter.openTask(target.owner_session_id);
    return true;
  }
  if (target.entity_type === 'todo' && target.source_record_id && adapter.openTodo) {
    adapter.openTodo(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'meeting' && target.source_record_id && adapter.openMeeting) {
    adapter.openMeeting(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'conversation' && target.source_record_id && adapter.openConversation) {
    adapter.openConversation(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'external_record' && adapter.openExternalUrl) {
    const openUrl = typeof target.metadata?.open_url === 'string' ? target.metadata.open_url : null;
    const url = extractHttpUrl(openUrl) || extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name);
    if (url) {
      adapter.openExternalUrl(url);
      return true;
    }
  }
  return false;
}

interface RecordsQueryResponse {
  nodes?: Array<{
    id: string;
    entity_type: string;
    display_name: string;
    summary?: string;
    work_state?: string | null;
    waiting_on_user?: boolean;
    attributes?: Record<string, unknown>;
  }>;
  stats?: { total_matching_count?: number; has_more?: boolean; offset?: number };
}

/** Lists the entities of one type through the same view query the Pensieve table uses, newest first. */
export async function queryEntityRecords(
  entityType: string,
  options: { search?: string; limit?: number; offset?: number } = {},
): Promise<EntityRecordsPage> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  const offset = Math.max(options.offset ?? 0, 0);
  const search = options.search?.trim();
  const data = await graphRequest<RecordsQueryResponse>('POST', '/api/v1/graph/views/query', {
    title: `${entityType} records`,
    layout: 'table',
    entity_types: [entityType],
    work_states: null,
    include_archived_tasks: true,
    include_edges: false,
    include_suggested: false,
    sort_mode: 'recent',
    ...(search ? { search_query: search } : {}),
    limit,
    offset,
  });
  const records: EntityRecord[] = (data.nodes ?? []).map((node) => ({
    id: node.id,
    entity_type: node.entity_type,
    display_name: node.display_name,
    summary: node.summary ?? '',
    work_state: node.work_state ?? null,
    waiting_on_user: Boolean(node.waiting_on_user),
    attributes: node.attributes ?? {},
  }));
  const total = data.stats?.total_matching_count ?? offset + records.length;
  return { records, total, offset: data.stats?.offset ?? offset, hasMore: data.stats?.has_more ?? offset + records.length < total };
}
