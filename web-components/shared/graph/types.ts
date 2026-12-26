export interface GraphEntity {
  id: string;
  entity_type: string;
  display_name: string;
  canonical_key: string | null;
  source_table: string | null;
  source_record_id: string | null;
  summary: string;
  status: 'active' | 'merged' | 'archived';
  origin: 'system' | 'user' | 'agent_auto' | 'agent_suggested';
  last_actor: 'system' | 'user' | 'agent';
  metadata: Record<string, unknown>;
  owner_session_id?: string | null;
  owner_task_title?: string | null;
}

export interface GraphEdge {
  id: string;
  from_entity_id: string;
  to_entity_id: string;
  edge_type: string;
  role: string;
  state: 'active' | 'suggested' | 'undone' | 'dismissed';
  origin: 'system' | 'user' | 'agent_auto' | 'agent_suggested';
  last_actor: 'system' | 'user' | 'agent';
  confidence: number;
  reason: string;
  source_agent_task_id: string | null;
  metadata: Record<string, unknown>;
}

export interface GraphAttribute {
  id: string;
  entity_id: string;
  attr_key: string;
  value_type: string;
  value: unknown;
  state: 'active' | 'suggested' | 'undone' | 'dismissed';
  origin: 'system' | 'user' | 'agent_auto' | 'agent_suggested';
  last_actor: 'system' | 'user' | 'agent';
  reason: string;
}

export interface RelatedWorkItem {
  id: string;
  entity_type: string;
  display_name: string;
  source_table: string | null;
  source_record_id: string | null;
  work_state: string | null;
  waiting_on_user: boolean;
  owner_session_id: string | null;
  owner_task_title?: string | null;
}

export interface GraphAnnotation {
  id: string;
  from_entity_id: string;
  to_entity_id: string;
  reason: string;
  source_agent_task_id: string | null;
  created_at: string;
  from_display_name: string;
}

export interface IncomingAnnotation extends GraphAnnotation {
  from_entity_type?: string;
  from_source_record_id?: string | null;
  from_root_task_id?: string | null;
  target_entity_type?: string;
  target_source_record_id?: string | null;
  target_display_name?: string;
  target_checklist_item_id?: string | null;
}

export interface SharedChecklistItem {
  edge_id: string;
  checklist_entity_id: string;
  item_id: string;
  title: string;
  detail: string;
  status: string;
  note: string;
  waiting_on: string;
  has_pending_decision: boolean;
  owner_root_task_id: string;
  owner_task_title: string;
  latest_event_text: string;
  latest_event_at: string;
  updated_at: string;
}

export interface SharedPeerTask {
  task_entity_id: string;
  root_task_id: string;
  task_title: string;
}

export interface GraphNeighborhood {
  entity: GraphEntity;
  work_state: Record<string, unknown> | null;
  attributes: GraphAttribute[];
  edges: GraphEdge[];
  neighbors: Record<string, GraphEntity>;
}

export interface RecordGraphContext {
  entity: GraphEntity;
  task_entity?: GraphEntity;
  neighborhood: GraphNeighborhood | null;
  related_work: RelatedWorkItem[];
  annotations: GraphAnnotation[];
  incoming_annotations?: IncomingAnnotation[];
  shared_checklist_items?: SharedChecklistItem[];
  shared_with_tasks?: Record<string, SharedPeerTask[]>;
}

export interface EntityMergeResult {
  target_entity: GraphEntity;
  source_entity_id: string;
  aliases_transferred: number;
  edges_moved: number;
  edges_deduplicated: number;
  self_loops_dropped: number;
  attrs_transferred: number;
  affected_task_ids: string[];
}

export interface HistoricalRelinkProgress {
  active: boolean;
  started_at: string | null;
  finished_at: string | null;
  total: number;
  processed: number;
  linked: number;
  failed: number;
  skipped: number;
  cancel_requested: boolean;
  last_error: string | null;
}

export interface NavigableGraphTarget {
  entity_type: string;
  source_record_id?: string | null;
  owner_session_id?: string | null;
  canonical_key?: string | null;
  display_name: string;
  metadata?: Record<string, unknown>;
}

/** Platform-agnostic navigation adapter injected by each host surface (macOS WKWebView, WebView2, browser, etc.). */
export interface GraphNavigationAdapter {
  openTask?: (rootTaskId: string) => void;
  openTodo?: (todoId: string) => void;
  openMeeting?: (meetingId: string) => void;
  openConversation?: (conversationId: string) => void;
  openExternalUrl?: (url: string) => void;
}

export const MERGEABLE_ENTITY_TYPES = new Set([
  'client',
  'project',
  'initiative',
  'matter',
  'person',
  'contact',
  'topic',
  'workspace',
  'external_record',
]);

export interface EntityTypeDefinition {
  type_key: string;
  label: string;
  plural_label: string;
  description: string;
  icon_hint: string;
  is_hub: boolean;
  default_layout: 'grouped_cards' | 'table' | 'constellation_3d' | string;
  is_builtin: boolean;
  status?: 'active' | 'archived' | string;
  entity_count?: number;
}

export interface AttributeDefinition {
  id: string;
  entity_type: string | null;
  key: string;
  label: string;
  value_type: 'text' | 'number' | 'boolean' | 'enum' | 'date' | 'entity_ref' | 'json' | string;
  enum_values?: string[];
  description: string;
  is_builtin: boolean;
  /** True only for the fields Basil seeds itself, which cannot be deleted. Older built-in rows that are no longer seeded are deletable. Absent when an older backend answers. */
  is_protected?: boolean;
  /** For an entity_ref field, the entity type the link must point at. */
  target_entity_type?: string | null;
  /** False hides the field from the sidebar attribute editors. Absent when an older backend answers, which means on. */
  ui_editable?: boolean;
  /** False keeps the field out of the Filters dialogs. Absent when an older backend answers, which means on. */
  ui_filterable?: boolean;
}

export interface ScopedSweepResult {
  entity_id: string;
  entity_name: string;
  search_terms: string[];
  candidates_scanned: number;
  auto_linked_count: number;
  suggested_count: number;
  skipped_count: number;
  model_scored: boolean;
  auto_linked: Array<{
    edge_id: string;
    entity_id: string;
    entity_type: string;
    title: string;
    edge_type: string;
    confidence: number;
    reason: string;
  }>;
  suggested: Array<{
    edge_id: string;
    entity_id: string;
    entity_type: string;
    title: string;
    edge_type: string;
    confidence: number;
    reason: string;
  }>;
}

export interface BulkEntityUpsertItem {
  entity_type: string;
  display_name: string;
  canonical_key?: string;
  summary?: string;
  aliases?: string[];
  attributes?: Record<string, unknown>;
  link_to_entity_ids?: string[];
  edge_type?: string;
}

export interface BulkEntityUpsertResult {
  count: number;
  entities: GraphEntity[];
  edges_created: number;
}

/** One entity of a given type, as the records table lists it. */
export interface EntityRecord {
  id: string;
  entity_type: string;
  display_name: string;
  summary: string;
  work_state: string | null;
  waiting_on_user: boolean;
  attributes: Record<string, unknown>;
}

export interface EntityRecordsPage {
  records: EntityRecord[];
  /** Every record of this type that matches the search, not only this page. */
  total: number;
  offset: number;
  hasMore: boolean;
}
