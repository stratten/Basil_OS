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

export interface GraphRenderPredicate {
  entity_types?: string[] | null;
  entity_ids?: string[] | null;
  work_states?: string[] | null;
  waiting_on_user?: boolean | null;
  overdue?: boolean | null;
  priority_gte?: number | null;
  severity_gte?: number | null;
  effort_gte?: number | null;
  attribute_matches?: RenderAttributePredicate[];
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

export interface GraphViewSpec {
  version?: number;
  title: string;
  layout: 'grouped_cards' | 'table' | 'force_2d' | 'constellation_3d';
  entity_types: string[];
  work_states?: string[] | null;
  waiting_on_user_only?: boolean;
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
  reason?: string;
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
  owner_session_id: string | null;
  owner_task_title?: string | null;
  priority_num: number | null;
  severity_num: number | null;
  effort_num: number | null;
  due_at: string | null;
  last_synced_at?: string | null;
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
  }>;
  groups: GraphViewGroup[];
  stats: {
    node_count: number;
    total_matching_count?: number;
    offset?: number;
    has_more?: boolean;
    edge_count: number;
    waiting_on_user_count: number;
    group_count: number;
  };
  coverage_warnings: string[];
  type_definitions?: EntityTypeDefinition[];
  attribute_definitions?: AttributeDefinitionItem[];
  freshness?: GraphViewFreshness;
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

export const GRAPH_LENS_OPEN_VIEW_EVENT = 'basil:open-graph-lens-view';
const PENDING_SAVED_VIEW_STORAGE_KEY = 'basil.graphLens.pendingSavedViewId';

export function dispatchOpenGraphLensView(savedViewId: string): void {
  const cleanId = (savedViewId || '').trim();
  if (!cleanId) return;
  try {
    sessionStorage.setItem(PENDING_SAVED_VIEW_STORAGE_KEY, cleanId);
  } catch {
    // ignore storage restriction
  }
  window.dispatchEvent(new CustomEvent(GRAPH_LENS_OPEN_VIEW_EVENT, { detail: { savedViewId: cleanId } }));
}

export function consumePendingGraphLensViewId(): string | null {
  try {
    const hash = window.location.hash || '';
    const match = hash.match(/graph-lens\/view\/([A-Za-z0-9_-]+)/);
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

export async function submitGraphLensAgentPrompt(params: {
  prompt: string;
  surfaceInstanceId: string;
  savedViewId?: string | null;
  currentSpec: GraphViewSpec;
  recentTurns: Array<{ prompt: string; reply: string }>;
}): Promise<{
  success: boolean;
  agent_task_id?: string | null;
  message?: string;
}> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/agent-tasks/process`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agent_task: params.prompt,
      execution_options: {
        skip_skill_check: true,
        skip_standing_rules: true,
        ephemeral_if_read_only: true,
        surface_context: {
          surface: 'graph_lens',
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
