import { request } from './api';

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
  updated_at?: string | null;
  edge_type: string;
  edge_reason: string;
}

export interface CrossSessionAnnotation {
  id: string;
  from_entity_id: string;
  to_entity_id: string;
  from_display_name: string;
  reason: string;
  created_at: string;
}

import type {
  IncomingAnnotation,
  SharedChecklistItem,
  SharedPeerTask,
} from '@shared/graph/types';

export type { IncomingAnnotation, SharedChecklistItem, SharedPeerTask };

export interface TaskGraphContext {
  entity?: GraphEntity;
  task_entity: GraphEntity;
  neighborhood: {
    entity: GraphEntity;
    work_state: Record<string, unknown> | null;
    attributes: GraphAttribute[];
    edges: GraphEdge[];
    neighbors: Record<string, GraphEntity>;
  } | null;
  related_work: RelatedWorkItem[];
  annotations: CrossSessionAnnotation[];
  incoming_annotations?: IncomingAnnotation[];
  shared_checklist_items?: SharedChecklistItem[];
  shared_with_tasks?: Record<string, SharedPeerTask[]>;
}

export function fetchTaskGraphContext(rootTaskId: string): Promise<TaskGraphContext> {
  return request('GET', `/api/v1/graph/tasks/${encodeURIComponent(rootTaskId)}/context`);
}

export function reviewGraphEdge(
  edgeId: string,
  action: 'undo' | 'accept' | 'dismiss',
): Promise<{ edge: GraphEdge }> {
  return request('POST', `/api/v1/graph/edges/${encodeURIComponent(edgeId)}/review`, { action });
}

export function reviewGraphAttribute(
  attributeId: string,
  action: 'undo' | 'accept' | 'dismiss',
): Promise<{ attribute: GraphAttribute }> {
  return request('POST', `/api/v1/graph/attributes/${encodeURIComponent(attributeId)}/review`, { action });
}
