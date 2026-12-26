import type {
  AgentTaskListItem,
  AgentTaskDetail,
  CheckpointField,
  ScheduledAgentTask,
  ScheduledAgentTaskRun,
  ScheduledChainConfig,
  TimelineEntry,
} from '../types';
import type { AgentTaskFilterParams } from '../components/sidebar/sidebarFilters';
import { setSharedGraphApiBaseUrl } from '@shared/graph/entityGraphApi';

let baseUrl = '';

export function setBaseUrl(port: number) {
  baseUrl = `http://localhost:${port}`;
  setSharedGraphApiBaseUrl(baseUrl);
}

export function isApiReady(): boolean {
  return baseUrl.length > 0;
}

export function getBaseUrl(): string {
  return baseUrl;
}

export interface TodoOriginSource {
  source_kind: string;
  source_id: string;
  source_locator: Record<string, unknown>;
}

export interface TodoOriginDetail {
  id: string;
  sources: TodoOriginSource[];
}

export function getTodoOriginDetail(todoId: string): Promise<TodoOriginDetail> {
  return request('GET', `/api/v1/todos/items/${encodeURIComponent(todoId)}`);
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function messageFromErrorPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  const detail = record.detail;
  if (typeof detail === 'string' && detail.trim()) {
    return detail.trim();
  }
  if (detail && typeof detail === 'object') {
    const detailRecord = detail as Record<string, unknown>;
    if (typeof detailRecord.message === 'string' && detailRecord.message.trim()) {
      return detailRecord.message.trim();
    }
    if (typeof detailRecord.error === 'string' && detailRecord.error.trim()) {
      return detailRecord.error.trim();
    }
  }
  return null;
}

async function responseErrorMessage(method: string, path: string, resp: Response): Promise<string> {
  const fallback = `API ${method} ${path} failed: ${resp.status}`;
  const responseText = await resp.text();
  if (!responseText.trim()) return fallback;
  try {
    const parsed = JSON.parse(responseText) as unknown;
    const parsedMessage = messageFromErrorPayload(parsed);
    return parsedMessage ? `${parsedMessage} (${resp.status})` : fallback;
  } catch {
    return `${responseText.trim()} (${resp.status})`;
  }
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!baseUrl) {
    throw new Error(`API ${method} ${path} requested before host initialization`);
  }

  let resp: Response;
  try {
    resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    await delay(600);
    resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  if (!resp.ok) {
    throw new Error(await responseErrorMessage(method, path, resp));
  }
  return resp.json();
}

// History
type AgentTaskListResponse = {
  agentTasks: AgentTaskListItem[];
  total_count: number;
  has_more: boolean;
};

function appendFilterParams(params: URLSearchParams, filters: AgentTaskFilterParams | undefined): void {
  if (!filters) return;
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
}

export async function listAgentTasks(
  limit = 50,
  offset = 0,
  status?: string,
  options: { archived?: boolean; filters?: AgentTaskFilterParams } = {}
): Promise<AgentTaskListResponse> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (status) params.set('status', status);
  if (options.archived) params.set('archived', 'true');
  appendFilterParams(params, options.filters);
  return request('GET', `/api/v1/agent-tasks/history?${params}`);
}

export async function searchAgentTasks(
  query: string,
  limit = 50,
  offset = 0,
  options: { archived?: boolean; filters?: AgentTaskFilterParams } = {}
): Promise<AgentTaskListResponse> {
  const params = new URLSearchParams({ query, limit: String(limit), offset: String(offset) });
  if (options.archived) params.set('archived', 'true');
  appendFilterParams(params, options.filters);
  return request('GET', `/api/v1/agent-tasks/agent-task-history/search?${params}`);
}

export interface PendingFollowUpsResponse {
  follow_ups: Array<{ root_task_id: string; due_at: string }>;
}

export async function getPendingFollowUps(): Promise<PendingFollowUpsResponse> {
  return request('GET', '/api/v1/agent-tasks/follow-ups/pending');
}

export interface ActiveAgentWaitsResponse {
  waits: Array<{ agent_task_id: string; resume_at_epoch_ms: number; reason: string }>;
}

/** The waits a running task is in the middle of, for a window that opened or reconnected after the start event went by. */
export async function getActiveAgentWaits(): Promise<ActiveAgentWaitsResponse> {
  return request('GET', '/api/v1/agent-tasks/waits/active');
}

export interface ActiveConnectionStateRecord {
  agent_task_id: string;
  state: 'waiting_for_model' | 'reconnecting';
  model_label: string;
  started_at_epoch_ms: number;
  attempt: number;
  next_retry_at_epoch_ms: number | null;
  deadline_at_epoch_ms: number | null;
  fallback_model_label: string | null;
  reason: string;
}

export interface ActiveConnectionStatesResponse {
  states: ActiveConnectionStateRecord[];
}

/** Live model-silence and reconnection states for running tasks, so a freshly opened window renders accurate countdowns. */
export async function getActiveConnectionStates(): Promise<ActiveConnectionStatesResponse> {
  return request('GET', '/api/v1/agent-tasks/connection-states/active');
}

export type ConnectionActionKind = 'retry_now' | 'pause_now' | 'switch_fallback_now' | 'dont_switch_pause';

/** Immediately retry, pause, switch to local fallback, or stay paused while a running task is stalled or reconnecting. */
export async function sendConnectionAction(
  agentTaskId: string,
  action: ConnectionActionKind,
): Promise<{ success: boolean; status: string }> {
  return request('POST', `/api/v1/agent-tasks/sessions/${encodeURIComponent(agentTaskId)}/connection-action`, { action });
}

/** The user's default for where approvals and questions from Basil appear, as Settings under Permissions stores it. Reading is open to this window; changing it happens in Settings. */
export async function getApprovalPresentationSetting(): Promise<{ approval_presentation: string }> {
  return request('GET', '/api/v1/agent-tasks/approval/settings');
}

/** Whether the chain's auto-approve switch is on. Reading is open to this window; changing it goes through native, which holds the credential and asks the user to confirm. */
export async function getTaskAutoApprove(rootTaskId: string): Promise<{ enabled: boolean }> {
  return request('GET', `/api/v1/agent-tasks/auto-approve/${encodeURIComponent(rootTaskId)}`);
}

/** The independence level that applies to the chain, where it came from, and the Settings default. Reading is open to this window; changing it goes through native, which holds the credential. */
export async function getTaskIndependence(rootTaskId: string): Promise<{ level: 'careful' | 'balanced' | 'independent'; source: 'chain' | 'default'; default_level: 'careful' | 'balanced' | 'independent' }> {
  return request('GET', `/api/v1/agent-tasks/independence/${encodeURIComponent(rootTaskId)}`);
}

/** What the reader has typed into one of a chain's boxes and not sent, as the backend stores it on the chain's root task. */
export interface ComposerDraftPayload {
  html: string;
  reference_paths: string[];
}

/** The unsent drafts of the chain containing this task, keyed by box kind ('follow-up' or 'note'). */
export async function getComposerDrafts(agentTaskId: string): Promise<{ drafts: Record<string, ComposerDraftPayload> }> {
  return request('GET', `/api/v1/agent-tasks/composer-drafts/${encodeURIComponent(agentTaskId)}`);
}

/** Replaces one box's draft on the chain containing this task. An empty draft removes it. */
export async function putComposerDraft(
  agentTaskId: string,
  kind: string,
  draft: ComposerDraftPayload,
): Promise<{ success: boolean }> {
  return request('PUT', `/api/v1/agent-tasks/composer-drafts/${encodeURIComponent(agentTaskId)}/${encodeURIComponent(kind)}`, draft);
}

/** Stops every still-scheduled follow-up check for one chain; resolves with how many were canceled. */
export async function cancelPendingFollowUps(rootTaskId: string): Promise<{ success: boolean; canceled_count: number }> {
  return request('DELETE', `/api/v1/agent-tasks/follow-ups/${encodeURIComponent(rootTaskId)}`);
}

/** Asks the soonest scheduled follow-up check of one chain to run now; resolves with 1 when a check was brought forward and 0 when nothing was waiting. */
export async function checkFollowUpNow(rootTaskId: string): Promise<{ success: boolean; brought_forward: number }> {
  return request('POST', `/api/v1/agent-tasks/follow-ups/${encodeURIComponent(rootTaskId)}/check-now`);
}

const pendingAgentTaskDetails = new Map<string, Promise<AgentTaskDetail>>();

/** A task and its follow-up chain. Older finished turns come back lean (`timeline_complete: false`): their decisions, commands, final summary and artifacts, without the step-by-step activity, which `getAgentTaskExecutionTimeline` loads when the reader opens it. */
export function getAgentTaskDetail(agentTaskId: string): Promise<AgentTaskDetail> {
  // Several places can ask for the same chain at once (opening a task hydrates it and also refreshes its history), and a long chain is expensive to build. Requests that overlap share one round trip.
  const pending = pendingAgentTaskDetails.get(agentTaskId);
  if (pending) return pending;
  const fetched: Promise<AgentTaskDetail> = request<AgentTaskDetail>('GET', `/api/v1/agent-tasks/${agentTaskId}?timeline=lean`)
    .finally(() => {
      pendingAgentTaskDetails.delete(agentTaskId);
    });
  pendingAgentTaskDetails.set(agentTaskId, fetched);
  return fetched;
}

/** One turn's complete execution timeline. */
export async function getAgentTaskExecutionTimeline(agentTaskId: string): Promise<{ agent_task_id: string; execution_timeline: TimelineEntry[] }> {
  return request('GET', `/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}/execution-timeline`);
}

export interface AgentTaskChainVersion {
  agent_task_id: string;
  chain_version: string;
  /** True when every turn has finished and the chain has been quiet long enough that the version can be trusted. */
  settled: boolean;
}

/** A cheap check of whether a chain has changed since a copy of it was kept. */
export async function getAgentTaskChainVersion(agentTaskId: string): Promise<AgentTaskChainVersion> {
  return request('GET', `/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}/chain-version`);
}

export interface AgentTaskSearchMatches {
  tokens: string[];
  matched_turn_ids: string[];
}

/** The turns of one chain that contain the sidebar search text, in chain order. */
export async function getAgentTaskSearchMatches(rootTaskId: string, query: string): Promise<AgentTaskSearchMatches> {
  const params = new URLSearchParams({ query });
  return request('GET', `/api/v1/agent-tasks/${encodeURIComponent(rootTaskId)}/search-matches?${params}`);
}

export interface ArtifactRevisionItem {
  revision: number;
  display_name: string;
  content_kind: 'markdown' | 'html' | 'text' | 'code' | 'json' | 'yaml' | 'xml';
  byte_count: number;
  created_at: string;
}

export async function listArtifactRevisions(
  agentTaskId: string,
  artifactId: string
): Promise<{ revisions: ArtifactRevisionItem[] }> {
  return request(
    'GET',
    `/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}/artifacts/${encodeURIComponent(artifactId)}/revisions`
  );
}

export interface ArtifactRevisionContent extends ArtifactRevisionItem {
  content: string;
  content_sha256: string;
}

export async function getArtifactRevision(
  agentTaskId: string,
  artifactId: string,
  revision: number
): Promise<ArtifactRevisionContent> {
  return request(
    'GET',
    `/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}/artifacts/${encodeURIComponent(artifactId)}/revisions/${revision}`
  );
}

export async function deleteAgentTask(agentTaskId: string): Promise<{ success: boolean }> {
  return request('DELETE', `/api/v1/agent-tasks/${agentTaskId}?cascade=true`);
}

export async function archiveAgentTask(agentTaskId: string): Promise<{ success: boolean }> {
  return request('POST', `/api/v1/agent-tasks/${agentTaskId}/archive`);
}

export async function unarchiveAgentTask(agentTaskId: string): Promise<{ success: boolean }> {
  return request('POST', `/api/v1/agent-tasks/${agentTaskId}/unarchive`);
}

/** Gives the chain containing the task a title the person typed. Resolves with the title as the server saved it, which has its whitespace collapsed and its length capped. */
export async function renameAgentTask(agentTaskId: string, title: string): Promise<{ success: boolean; title: string }> {
  return request('POST', `/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}/title`, { title });
}

// Approval
export async function evaluateApproval(
  command: string,
  context?: Record<string, unknown>
): Promise<{
  needs_approval: boolean;
  reason: string;
  risk_level: string;
  is_blocked: boolean;
  block_reason?: string;
}> {
  return request('POST', '/api/v1/agent-tasks/approval/evaluate', { command, context });
}

export interface PendingExecutionApproval {
  approval_id: string;
  agent_task_id: string;
  command: string;
  reason: string;
  risk_level: 'low' | 'medium' | 'high' | 'critical';
  generalized_pattern: string;
  execution_type?: 'shell' | 'applescript' | 'browser_foreground_control' | 'mcp_connection_setup';
  script_content?: string | null;
  revision: number;
  context?: Record<string, unknown>;
  risk_metadata?: Record<string, unknown> | null;
}

export interface PendingExecutionApprovalSet {
  approvals: PendingExecutionApproval[];
  orphaned_approval_ids: string[];
}

export async function getPendingExecutionApprovals(
  agentTaskId: string
): Promise<PendingExecutionApprovalSet> {
  return request('GET', `/api/v1/agent-tasks/${agentTaskId}/execution-approvals/pending`);
}

export async function recoverOrphanedExecutionApprovals(
  agentTaskId: string,
  approvalIds: string[],
): Promise<{ canceled_approval_ids: string[] }> {
  return request(
    'POST',
    `/api/v1/agent-tasks/${agentTaskId}/execution-approvals/recover`,
    { approval_ids: approvalIds },
  );
}

export async function submitApprovalDecision(params: {
  approval_id: string;
  command: string;
  approved: boolean;
  remember_choice: boolean;
  pattern_type?: string;
  description?: string;
  agent_task_id?: string;
  expected_revision?: number;
  /** Optional guidance typed with the decision; the agent reads it in the same turn, whether the command was approved or denied. */
  user_note?: string;
}): Promise<{ success: boolean; message: string }> {
  return request('POST', '/api/v1/agent-tasks/approval/decide', params);
}

export async function submitBrowserSensitiveFillApproval(params: {
  approval_id: string;
  approved: boolean;
  remember_domain: boolean;
  sensitive_value?: string;
}): Promise<{ success: boolean; message: string }> {
  return request('POST', '/settings/browser-automation/sensitive-value/approve', params);
}

export async function submitSettingsChangeApproval(params: {
  approval_id: string;
  approved: boolean;
}): Promise<{ success: boolean; message: string }> {
  return request('POST', '/app-control/settings-change/approve', params);
}

export async function submitProviderPermissionDecision(params: {
  agent_task_id: string;
  interaction_id: string;
  outcome?: 'selected' | 'cancel';
  selected_option_id?: string;
}): Promise<{ success: boolean; message: string }> {
  return request(
    'POST',
    `/api/v1/agent-tasks/${params.agent_task_id}/provider-interactions/${params.interaction_id}/permission-decision`,
    {
      outcome: params.outcome ?? 'selected',
      selected_option_id: params.selected_option_id,
    }
  );
}

// Command input relayed from a running shell command
export interface PendingCommandInput {
  request_id: string;
  agent_task_id: string;
  prompt: string;
  secret: boolean;
  command: string;
  created_at: number;
  expires_at: number;
}

export async function getPendingCommandInputs(
  agentTaskId: string
): Promise<{ requests: PendingCommandInput[] }> {
  return request('GET', `/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}/command-input/pending`);
}

export async function submitCommandInput(params: {
  request_id: string;
  agent_task_id?: string;
  action: 'answer' | 'cancel';
  value?: string;
}): Promise<{ success: boolean; message: string }> {
  return request(
    'POST',
    `/api/v1/agent-tasks/command-input/${encodeURIComponent(params.request_id)}/respond`,
    { action: params.action, value: params.value, agent_task_id: params.agent_task_id }
  );
}

// Checkpoint / Sessions
export async function getCheckpointStatus(
  agentTaskId: string
): Promise<{ agent_task_id: string; has_checkpoint: boolean; can_resume: boolean; message: string }> {
  return request('GET', `/api/v1/agent-tasks/sessions/${agentTaskId}/checkpoint-status`);
}

export async function continueSession(
  agentTaskId: string,
  userInput: string,
  metadata?: Record<string, unknown>
): Promise<{ success: boolean; message: string; result?: string }> {
  return request('POST', `/api/v1/agent-tasks/sessions/${agentTaskId}/continue`, {
    agent_task_id: agentTaskId,
    user_input: userInput,
    metadata,
  });
}

export async function addClarification(
  agentTaskId: string,
  clarificationText: string
): Promise<{ success: boolean; agent_task_id: string; message: string; error?: string }> {
  return request('POST', `/api/v1/agent-tasks/${agentTaskId}/clarifications`, {
    agent_task_id: agentTaskId,
    clarification_text: clarificationText,
  });
}

export async function respondToProviderInteraction(
  agentTaskId: string,
  interactionId: string,
  outcome: 'accept' | 'decline' | 'cancel',
  values?: Record<string, string>
): Promise<{ success: boolean; message: string }> {
  return request(
    'POST',
    `/api/v1/agent-tasks/${agentTaskId}/provider-interactions/${interactionId}/respond`,
    { outcome, values }
  );
}

export interface PendingProviderInteraction {
  id: string;
  message: string;
  fields: CheckpointField[];
}

export async function getPendingProviderInteraction(
  agentTaskId: string
): Promise<{ interaction: PendingProviderInteraction | null }> {
  return request('GET', `/api/v1/agent-tasks/${agentTaskId}/provider-interactions/pending`);
}

export interface CancelSessionResponse {
  success: boolean;
  message: string;
  finalized_via_agent: boolean;
  agent_task_id: string;
}

export async function cancelSession(
  agentTaskId: string,
  _reason?: string
): Promise<CancelSessionResponse> {
  return request('POST', `/api/v1/agent-tasks/sessions/${agentTaskId}/cancel`, {
    reason: 'User requested cancellation',
  });
}

export interface RunControlResponse {
  success: boolean;
  status: string;
  message_id?: string | null;
}

export async function pauseSession(agentTaskId: string): Promise<RunControlResponse> {
  return request('POST', `/api/v1/agent-tasks/sessions/${agentTaskId}/pause`, {});
}

export async function resumeSession(
  agentTaskId: string,
  note?: string,
  referencePaths?: string[],
  modelId?: string,
): Promise<RunControlResponse> {
  return request('POST', `/api/v1/agent-tasks/sessions/${agentTaskId}/resume`, {
    ...(note ? { note } : {}),
    ...(referencePaths?.length ? { reference_paths: referencePaths } : {}),
    ...(modelId ? { model_id: modelId } : {}),
  });
}

export interface QueuedNoteResponse {
  message_id: string;
  text: string;
  queued_at: string;
  attachment_count: number;
}

/** The notes this run has not read yet. They are kept by the backend, so every window shows the same ones. `max_note_chars` is the longest note this run's model can take and `warn_note_chars` is where a note starts to deserve a warning. */
export async function getQueuedNotes(agentTaskId: string): Promise<{ notes: QueuedNoteResponse[]; max_note_chars?: number; warn_note_chars?: number }> {
  return request('GET', `/api/v1/agent-tasks/sessions/${encodeURIComponent(agentTaskId)}/queued-notes`);
}

/** Takes back a note the run has not read yet. Rejects with a 409 once the run has read it. */
export async function cancelQueuedNote(agentTaskId: string, messageId: string): Promise<RunControlResponse> {
  return request('DELETE', `/api/v1/agent-tasks/sessions/${encodeURIComponent(agentTaskId)}/message/${encodeURIComponent(messageId)}`);
}

export async function sendRunMessage(
  agentTaskId: string,
  text: string,
  referencePaths?: string[],
  /** The checklist items whose decisions this note carries, so taking the note back returns them to staged. */
  decisionItemIds?: string[],
): Promise<RunControlResponse> {
  return request('POST', `/api/v1/agent-tasks/sessions/${agentTaskId}/message`, {
    text,
    ...(referencePaths?.length ? { reference_paths: referencePaths } : {}),
    ...(decisionItemIds?.length ? { decision_item_ids: decisionItemIds } : {}),
  });
}

// Reasoning models for model selector
export interface ReasoningModel {
  id: string;
  name: string;
  display_name: string;
  provider: string;
  category: 'local' | 'api' | 'custom';
  is_api_model: boolean;
  description?: string;
}

export async function getReasoningModels(): Promise<{
  models: ReasoningModel[];
  current_model: string;
  api_models_enabled: boolean;
}> {
  return request('GET', '/settings/api_models/reasoning');
}

// The Connections (MCP) a schedule can be tied to: what the picker needs, from the same list Settings shows.
export interface ScheduleConnection {
  id: string;
  friendly_name: string;
  description?: string | null;
  enabled: boolean;
  last_connection_status?: string | null;
  /** What identifies the connection for its icon; the name cannot, because the person can rename it. */
  server_url?: string | null;
  /** The icon the connection's server advertised, already fetched and checked by the backend, as a data URL. */
  server_icon_data_url?: string | null;
}

export async function listScheduleConnections(): Promise<{ connections: ScheduleConnection[] }> {
  return request('GET', '/settings/connections');
}

// Text follow-up / process agent task
export async function processAgentTask(params: {
  agent_task: string;
  display_prompt_markdown?: string;
  agent_task_id: string;
  root_task_id?: string;
  previous_task_id?: string;
  reference_paths?: string[];
  model_id?: string;
  local_preview_feedback?: {
    source_artifact_id: string;
    mode: 'static' | 'devServer';
    preview_url: string;
    location_status: 'current' | 'fallback';
    screenshot_path?: string;
    console_evidence?: string;
    session_id?: string;
    session_status?: 'starting' | 'running' | 'stopped' | 'error' | 'denied';
  };
}): Promise<unknown> {
  return request('POST', '/api/v1/agent-tasks/process', params);
}

// Retry
export async function retryAgentTask(
  agentTaskId: string,
  modelId?: string
): Promise<{ success: boolean; agent_task_id: string }> {
  return request('POST', `/api/v1/agent-tasks/${agentTaskId}/retry`, { model_id: modelId });
}

export interface SaveAgentTaskAsSkillResponse {
  slug?: string | null;
  title: string;
  body: string;
  when_to_use: string;
  triggers: string[];
  saved: boolean;
}

export async function saveAgentTaskAsSkill(
  agentTaskId: string,
  payload: {
    title?: string;
    body?: string;
    when_to_use?: string;
    triggers?: string[];
    preview_only?: boolean;
  }
): Promise<SaveAgentTaskAsSkillResponse> {
  return request('POST', `/api/v1/agent-tasks/${agentTaskId}/save-as-skill`, payload);
}

export async function submitAgentTaskFeedback(
  agentTaskId: string,
  payload: { user_rating: -1 | 0 | 1; user_feedback?: string }
): Promise<{ agent_task_id: string; user_rating: number; user_feedback?: string }> {
  return request('POST', `/api/v1/agent-tasks/${agentTaskId}/feedback`, payload);
}

// Scheduled agent tasks
export async function listScheduledAgentTasks(includeInactive = true): Promise<{ agent_tasks: ScheduledAgentTask[] }> {
  const params = new URLSearchParams({ include_inactive: includeInactive ? 'true' : 'false' });
  return request('GET', `/api/v1/agent-task-schedules?${params}`);
}

export async function getScheduledAgentTask(scheduledAgentTaskId: string): Promise<ScheduledAgentTask> {
  return request('GET', `/api/v1/agent-task-schedules/${scheduledAgentTaskId}`);
}

export async function createScheduledAgentTask(payload: {
  title: string;
  agent_task_text: string;
  schedule_type: string;
  schedule_config: Record<string, unknown>;
  timezone: string;
  source_type?: string;
  is_active?: boolean;
  // Optional list of absolute filesystem paths to attach as context
  // for every scheduled run. Omit to create a schedule with no
  // attachments; otherwise the backend serializes the list and
  // forwards it into process_agent_task_direct(reference_paths=...).
  reference_paths?: string[];
  // Optional Connections (MCP) ids every scheduled run is tied to. Omit for none.
  connection_ids?: string[];
  // Optional reasoning model to pin for every scheduled run. Omit to use
  // the default reasoning model.
  model_id?: string;
  // Optional chain settings. Omit for independent runs (one task per run).
  chain_config?: ScheduledChainConfig;
}): Promise<ScheduledAgentTask> {
  return request('POST', '/api/v1/agent-task-schedules', payload);
}

export async function updateScheduledAgentTask(
  scheduledAgentTaskId: string,
  payload: Partial<{
    title: string;
    agent_task_text: string;
    schedule_type: string;
    schedule_config: Record<string, unknown>;
    timezone: string;
    is_active: boolean;
    // Replaces the stored attachment list wholesale. Send an empty
    // array to clear all attachments; omit the field entirely to
    // leave the existing list unchanged.
    reference_paths: string[];
    // Replaces the stored connection ids wholesale. Send an empty array to
    // remove every tag; omit the field to leave them unchanged.
    connection_ids: string[];
    // Pin a reasoning model for scheduled runs. Send an empty string to go
    // back to the default model; omit the field to leave it unchanged.
    model_id: string;
    // Replaces the chain settings wholesale; send {mode: 'independent'} to stop chaining, omit to leave them unchanged.
    chain_config: ScheduledChainConfig;
  }>
): Promise<ScheduledAgentTask> {
  return request('PATCH', `/api/v1/agent-task-schedules/${scheduledAgentTaskId}`, payload);
}

export async function deleteScheduledAgentTask(scheduledAgentTaskId: string): Promise<{ success: boolean; message: string }> {
  return request('DELETE', `/api/v1/agent-task-schedules/${scheduledAgentTaskId}`);
}

export async function runScheduledAgentTaskNow(
  scheduledAgentTaskId: string
): Promise<{ success: boolean; run_id?: string; error?: string }> {
  return request('POST', `/api/v1/agent-task-schedules/${scheduledAgentTaskId}/run-now`);
}

export async function listScheduledAgentTaskRuns(
  scheduledAgentTaskId: string,
  limit = 100
): Promise<ScheduledAgentTaskRun[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  return request('GET', `/api/v1/agent-task-schedules/${scheduledAgentTaskId}/runs?${params}`);
}

export interface ScheduleInterpretationResponse {
  success: boolean;
  title?: string;
  agent_task_text?: string;
  schedule_type?: string;
  schedule_config?: Record<string, unknown>;
  timezone?: string;
  source_type: string;
  is_active: boolean;
  needs_user_confirmation: boolean;
  clarification_question?: string | null;
  context_id?: string | null;
  error?: string | null;
}

/**
 * Send a natural-language scheduling prompt to the backend interpreter.
 *
 * `userTimezone` is intentionally REQUIRED on the opts argument: the form
 * always has a current timezone in scope (defaulted to the browser-detected
 * IANA zone), and forcing every call site to pass it prevents the silent
 * "no timezone, server falls back to UTC, LLM asks for clarification"
 * round-trip that used to happen when the field was omitted.
 */
export async function interpretScheduledAgentTaskPrompt(
  prompt: string,
  opts: { contextId?: string; userTimezone: string }
): Promise<ScheduleInterpretationResponse> {
  return request('POST', '/api/v1/agent-task-schedules/interpret', {
    prompt,
    context_id: opts.contextId ?? null,
    user_timezone: opts.userTimezone,
  });
}
