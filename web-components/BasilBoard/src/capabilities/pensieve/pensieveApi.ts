import { getApiBaseUrl } from '../../services/api';

export interface EntityTypeDefinition {
  type_key: string;
  label: string;
  plural_label: string;
  description: string;
  icon_hint: string;
  is_hub: boolean;
  default_layout: 'grouped_cards' | 'table' | 'force_2d' | 'constellation_3d';
  is_builtin: boolean;
  status: string;
}

export interface AttributeDefinitionItem {
  id: string;
  entity_type: string | null;
  key: string;
  label: string;
  value_type: 'text' | 'number' | 'enum' | 'date' | 'boolean' | 'entity_ref' | 'json';
  enum_values?: string[] | null;
  target_entity_type?: string | null;
  description: string;
  is_builtin: boolean;
  /** False keeps the field out of the Filters dialog. Absent when an older backend answers, which means on. */
  ui_filterable?: boolean;
  ui_editable?: boolean;
}

export interface GraphViewFreshness {
  tier: 'live_local' | 'local_derived' | 'external';
  external_node_count: number;
  oldest_synced_at: string | null;
  newest_synced_at: string | null;
  last_refreshed_at: string | null;
  stale_after_hours: number;
  stale_count: number;
  age_hours: number | null;
  is_stale: boolean;
  newer_local_changes_count: number;
  needs_sweep_offer: boolean;
  refresh_recipe_available: boolean;
}

export interface RenderAttributePredicate {
  key: string;
  op?: 'eq' | 'neq' | 'in' | 'missing' | 'exists';
  value?: unknown;
}

/** A condition on one field of each item. `field` is activity, created, name, priority, severity, effort, due, or attr:<field key>. `older_than_days` keeps items whose date is not newer than N days ago, and `within_days` keeps those in the last N days. */
export interface GraphViewFieldFilter {
  field: string;
  op: 'eq' | 'neq' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'missing' | 'exists' | 'older_than_days' | 'within_days';
  value?: unknown;
  /** Also matches items where the field has no value. */
  include_missing?: boolean;
}

export interface GraphRenderPredicate {
  entity_types?: string[] | null;
  entity_ids?: string[] | null;
  work_states?: string[] | null;
  waiting_on_user?: boolean | null;
  decision_pending?: boolean | null;
  overdue?: boolean | null;
  priority_gte?: number | null;
  severity_gte?: number | null;
  effort_gte?: number | null;
  attribute_matches?: RenderAttributePredicate[];
  /** Matches by any field, with the same conditions as the view's field_filters. */
  field_matches?: GraphViewFieldFilter[];
  hop_distance_eq?: number | null;
  hop_distance_lte?: number | null;
  degree_gte?: number | null;
  has_local_work_links?: boolean | null;
  is_stale_external?: boolean | null;
  linked_to_entity_ids?: string[] | null;
}

export type GraphRenderColor = 'danger' | 'warning' | 'success' | 'primary' | 'secondary' | 'muted';
export type GraphRenderGlow = 'none' | 'soft' | 'pulse';

export interface GraphRenderStyle {
  color?: GraphRenderColor | null;
  glow?: GraphRenderGlow | null;
  scale?: number | null;
  opacity?: number | null;
  ring_override?: 1 | 2 | 3 | null;
}

export interface GraphRenderRule {
  id?: string | null;
  label?: string;
  priority?: number;
  when?: GraphRenderPredicate;
  style?: GraphRenderStyle;
}

export interface GraphViewAttributeFilter {
  key: string;
  op: 'eq' | 'neq' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'missing' | 'exists';
  value?: unknown;
  /** Also keeps items where the field is not set. */
  include_missing?: boolean;
}

export interface GraphViewSpec {
  version?: number;
  title: string;
  layout: 'grouped_cards' | 'table' | 'force_2d' | 'constellation_3d';
  entity_types: string[];
  work_states?: string[] | null;
  /** Leaves out done, canceled, and archived items but keeps everything with no work state, such as people and topics. */
  hide_finished?: boolean;
  /** Keeps only items with activity in the last N days: a task with a recent turn, its records, or anything that changed in that time. */
  active_within_days?: number | null;
  waiting_on_user_only?: boolean;
  /** Keeps only checklist items with an open structured decision the user has not sent yet, the same set that gets the amber ring. */
  decision_pending_only?: boolean;
  /** Keeps only items whose priority number is at least this; items with no priority number are left out. */
  min_priority?: number | null;
  /** Keeps only items whose severity number is at least this; items with no severity number are left out. */
  min_severity?: number | null;
  /** Keeps only items whose fields match every filter. An entity_ref field matches on the record it links to. */
  attribute_filters?: GraphViewAttributeFilter[];
  /** Keeps only items that meet every condition, each on any field, such as no activity in the last two months. */
  field_filters?: GraphViewFieldFilter[];
  include_archived_tasks?: boolean;
  search_query?: string | null;
  focus_entity_id?: string | null;
  max_hops?: number;
  filter_linked_entity_ids?: string[];
  filter_linked_max_hops?: number;
  columns?: string[] | null;
  saved_view_id?: string | null;
  group_by?: string | null;
  group_by_mode: 'entity_ref' | 'attribute' | 'entity_type' | 'work_state';
  sort_mode?: 'balanced' | 'recent' | 'attention_first';
  /** Orders the result by one field instead of the sort mode: activity, created, name, priority, severity, effort, due, or attr:<attribute key>. */
  sort_by?: string | null;
  sort_dir?: 'asc' | 'desc';
  /** Used with hide_finished: keeps a finished item when the task that owns it is still open. */
  keep_finished_on_open_tasks?: boolean;
  include_edges?: boolean;
  include_suggested?: boolean;
  size_metric?: 'effort' | 'priority' | 'severity' | 'degree' | null;
  color_metric?: 'work_state' | 'waiting_on_user' | 'entity_type' | 'severity' | 'priority' | null;
  render_rules?: GraphRenderRule[];
  limit?: number;
  offset?: number;
}

export interface GraphViewNodeLink {
  edge_id: string;
  edge_type: string;
  direction: 'outgoing' | 'incoming';
  state: string;
  entity_id: string;
  entity_type: string;
  display_name: string;
  source_record_id?: string | null;
  canonical_key?: string | null;
  owner_session_id?: string | null;
  work_state?: string | null;
  waiting_on_user?: boolean;
  /** When the linked task's next scheduled follow-up check is due, so the map can show its clock even when the view did not return the task itself. */
  next_follow_up_at?: string | null;
  /** The state marks of the linked item, present only when set, so an item drawn only from this link wears the same rings and dots as when the view returns it: the answer already sent to the agent, a paused run, an open decision, a staged answer, an update not yet viewed. */
  pending_agent_action?: boolean;
  paused?: boolean;
  decision_pending?: boolean;
  decision_staged?: boolean;
  unread?: boolean;
  reason?: string;
  /** True when this link is the record's own relationship, such as a checklist item to the task that owns it. It cannot be removed on its own. */
  record_backed?: boolean;
}

export interface GraphViewNode {
  id: string;
  entity_type: string;
  display_name: string;
  canonical_key?: string | null;
  source_table?: string | null;
  source_record_id?: string | null;
  summary: string;
  work_state: string | null;
  waiting_on_user: boolean;
  pending_agent_action?: boolean;
  /** The agent task was paused, by the user or by a lost connection. It is still unfinished, so its work state stays in progress. */
  paused?: boolean;
  /** The agent task's chain changed after the last time it was opened, acted on, or selected in the inspector, and it is not working right now. */
  unread?: boolean;
  /** The user has staged an answer on this item that has not been sent yet. */
  decision_staged?: boolean;
  /** The item has an open structured decision the user has not yet sent: offered and unanswered, or answered but only staged. */
  decision_pending?: boolean;
  owner_session_id: string | null;
  owner_task_title?: string | null;
  priority_num: number | null;
  severity_num: number | null;
  effort_num: number | null;
  due_at: string | null;
  last_synced_at?: string | null;
  /** UTC ISO time of the item's last activity: a task's last turn, a checklist item's or to-do's last update, or the entity's own update time. The map ranks by it so recent work is drawn ahead of old work. */
  last_activity_at?: string | null;
  created_at?: string | null;
  /** UTC ISO time the task's soonest scheduled follow-up check is due. Absent or null when none is scheduled. */
  next_follow_up_at?: string | null;
  open_url?: string | null;
  degree: number;
  hop_distance?: number | null;
  has_local_work_links?: boolean;
  is_overdue?: boolean;
  is_stale_external?: boolean;
  attributes: Record<string, unknown>;
  group_keys: string[];
  links?: GraphViewNodeLink[];
}

export interface GraphViewGroup {
  group_id: string;
  label: string;
  node_ids: string[];
  open_count: number;
  done_count: number;
  waiting_on_user_count: number;
  total_effort: number;
}

/** One field the result can be ordered by, counted from the items that match the view. */
export interface SortableField {
  key: string;
  label: string;
  value_type: 'date' | 'number' | 'text' | string;
  /** How many matching items have a value for this field. */
  count: number;
}

export interface GraphViewResult {
  spec: GraphViewSpec;
  nodes: GraphViewNode[];
  edges: Array<{
    id: string;
    from_entity_id: string;
    to_entity_id: string;
    edge_type: string;
    state: string;
    reason: string;
    record_backed?: boolean;
  }>;
  groups: GraphViewGroup[];
  stats: {
    node_count: number;
    total_matching_count?: number;
    offset?: number;
    has_more?: boolean;
    edge_count: number;
    waiting_on_user_count: number;
    waiting_on_user_total?: number;
    hidden_archived_count?: number;
    group_count: number;
  };
  coverage_warnings: string[];
  type_definitions?: EntityTypeDefinition[];
  attribute_definitions?: AttributeDefinitionItem[];
  freshness?: GraphViewFreshness;
  /** Fields the items in view can be ordered by. Absent from results of an older backend. */
  sortable_fields?: SortableField[];
}

export interface SavedGraphView {
  id: string;
  name: string;
  description: string;
  spec: GraphViewSpec;
  pinned?: boolean;
  refresh_recipe?: Record<string, unknown> | null;
  refresh_kind?: 'none' | 'local_derived' | 'external_sync';
  last_refreshed_at?: string | null;
  stale_after_hours?: number;
}

export const PENSIEVE_OPEN_VIEW_EVENT = 'basil:open-pensieve-view';
const PENDING_SAVED_VIEW_STORAGE_KEY = 'basil.pensieve.pendingSavedViewId';

export function dispatchOpenPensieveView(savedViewId: string): void {
  const cleanId = (savedViewId || '').trim();
  if (!cleanId) return;
  try {
    sessionStorage.setItem(PENDING_SAVED_VIEW_STORAGE_KEY, cleanId);
  } catch {
    // ignore storage restriction
  }
  window.dispatchEvent(new CustomEvent(PENSIEVE_OPEN_VIEW_EVENT, { detail: { savedViewId: cleanId } }));
}

export function consumePendingPensieveViewId(): string | null {
  try {
    const hash = window.location.hash || '';
    // Saved views created before the rename carry basil://graph-lens/view/ deep links, so both prefixes stay valid.
    const match = hash.match(/(?:pensieve|graph-lens)\/view\/([A-Za-z0-9_-]+)/);
    if (match?.[1]) return match[1];
    const stored = sessionStorage.getItem(PENDING_SAVED_VIEW_STORAGE_KEY);
    if (stored) {
      sessionStorage.removeItem(PENDING_SAVED_VIEW_STORAGE_KEY);
      return stored;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function queryGraphView(spec: GraphViewSpec): Promise<GraphViewResult> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/views/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(spec),
  });
  if (!response.ok) {
    throw new Error(`GraphViewSpec query failed (${response.status})`);
  }
  return (await response.json()) as GraphViewResult;
}

export async function deleteSavedGraphView(viewId: string): Promise<boolean> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/views/${encodeURIComponent(viewId)}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    throw new Error(`Failed to delete saved view (${response.status})`);
  }
  return true;
}

export async function listSavedGraphViews(): Promise<SavedGraphView[]> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/views`);
    if (!response.ok) return [];
    const data = (await response.json()) as { views?: SavedGraphView[] };
    return Array.isArray(data.views) ? data.views : [];
  } catch {
    return [];
  }
}

export async function saveGraphView(payload: {
  view_id?: string;
  name: string;
  description?: string;
  spec: GraphViewSpec;
  pinned?: boolean;
  refresh_recipe?: Record<string, unknown> | null;
  refresh_kind?: 'none' | 'local_derived' | 'external_sync';
  stale_after_hours?: number;
}): Promise<SavedGraphView> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/views`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`Failed to save view (${response.status})`);
  }
  const data = (await response.json()) as { view: SavedGraphView };
  return data.view;
}

export async function refreshSavedGraphView(viewId: string): Promise<{
  view_id: string;
  agent_task_id?: string | null;
  success: boolean;
  message: string;
}> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/views/${encodeURIComponent(viewId)}/refresh`, {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error(`Failed to start view refresh (${response.status})`);
  }
  return (await response.json()) as {
    view_id: string;
    agent_task_id?: string | null;
    success: boolean;
    message: string;
  };
}

export async function submitPensieveAgentPrompt(params: {
  prompt: string;
  agentTaskId?: string;
  surfaceInstanceId: string;
  savedViewId?: string | null;
  currentSpec: GraphViewSpec;
  recentTurns: Array<{ prompt: string; reply: string }>;
  /** Ask the backend to let the run steer and query the view only, and to offer agents instead of starting them. */
  confirmBeforeDelegating?: boolean;
  /** The user approved a delegation proposal, which lifts the gate for this run. */
  delegationConfirmed?: boolean;
}): Promise<{
  success: boolean;
  agent_task_id?: string | null;
  message?: string;
}> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/agent-tasks/process`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(params.agentTaskId ? { agent_task_id: params.agentTaskId } : {}),
      agent_task: params.prompt,
      execution_options: {
        skip_skill_check: true,
        skip_standing_rules: true,
        ephemeral_if_read_only: true,
        confirm_before_delegating: params.confirmBeforeDelegating === true,
        delegation_confirmed: params.delegationConfirmed === true,
        surface_context: {
          surface: 'pensieve',
          surface_instance_id: params.surfaceInstanceId,
          saved_view_id: params.savedViewId ?? null,
          current_spec: params.currentSpec,
          recent_turns: params.recentTurns.slice(-4),
        },
      },
    }),
  });
  if (!response.ok) {
    throw new Error(`Agent submission failed (${response.status})`);
  }
  return (await response.json()) as {
    success: boolean;
    agent_task_id?: string | null;
    message?: string;
  };
}
