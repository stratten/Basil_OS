import type {
  BasilBoardHydration,
  ConversationListItem,
  ConversationMessageItem,
  HomeTurnResponse,
  MeetingListItem,
  TodoBadgeCounts,
  TodoItemDetail,
  TodoStatus,
  TodoWorkerLaunchResponse,
  TodoWorkspaceHydration,
} from '../contracts';
import type { AgentTaskDetail } from '@agent-task/types';
import type { ConversationFilterParams } from '../capabilities/conversation/conversationFilters';
import { setBaseUrl as setAgentTaskApiBaseUrl } from '@agent-task/services/api';
import { setSharedGraphApiBaseUrl } from '@shared/graph/entityGraphApi';
import type { ActiveAgentTaskSummary } from '../activity/types';

let apiBaseUrl = 'http://127.0.0.1:8000';

export type TodoSortColumn = 'created_at' | 'updated_at' | 'due_at' | 'title' | 'status' | 'priority';
export type TodoSortDirection = 'asc' | 'desc';
export interface TodoSortBy {
  column: TodoSortColumn;
  /** Omitted means "use the column's own sensible default direction",
   * matching the backend's `sort_direction`-optional contract. */
  direction?: TodoSortDirection;
}
export interface TodoWorkspacePageOptions {
  query?: string;
  statuses?: string[];
  limit?: number;
  cursor?: string;
}
/** `listTodoItems` is cursor-paginated and only ever sorts by a single
 * monotonic column; it is intentionally not widened alongside the
 * `/workspace` endpoint's flexible sort (see plan-sanctioned deferrals). */
export type TodoItemsSortBy = 'created_at' | 'updated_at';

export function configureApiBaseUrl(baseUrl: string): void {
  apiBaseUrl = baseUrl.replace(/\/$/, '');
  setAgentTaskApiBaseUrl(new URL(apiBaseUrl).port ? Number(new URL(apiBaseUrl).port) : 80);
  setSharedGraphApiBaseUrl(apiBaseUrl);
}

export function getApiBaseUrl(): string {
  return apiBaseUrl;
}

export interface ReasoningModel {
  id: string;
  name: string;
  display_name: string;
  provider: string;
  category: 'local' | 'api' | 'custom';
  is_api_model: boolean;
  description?: string;
}

/** A failed request. `message` is always plain words for the owner; the status and the parsed body stay available to callers that need the server's current copy. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.body = body;
  }
}

/** The words in a FastAPI `detail`: a string, a list of validation entries with a `msg`, or an object that wraps either. */
function detailWords(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (Array.isArray(value)) {
    const messages = value
      .map((entry) => (entry && typeof entry === 'object' && typeof (entry as { msg?: unknown }).msg === 'string' ? (entry as { msg: string }).msg.trim() : ''))
      .filter(Boolean);
    return messages.length > 0 ? messages.join(' ') : null;
  }
  if (value && typeof value === 'object') {
    const wrapped = value as { detail?: unknown; message?: unknown };
    return detailWords(wrapped.detail) ?? detailWords(wrapped.message);
  }
  return null;
}

/** A 409 that carries the server's current `item` is a lost revision race, which is the same event wherever it happens. */
function isRevisionConflict(status: number, body: unknown): boolean {
  if (status !== 409 || !body || typeof body !== 'object') return false;
  const record = body as { item?: unknown; detail?: unknown };
  if (record.item && typeof record.item === 'object') return true;
  return Boolean(record.detail && typeof record.detail === 'object' && (record.detail as { item?: unknown }).item);
}

/** The sentence the owner reads for a failed request. It never shows a response body, an id, or JSON. */
export function readableRequestError(status: number, body: unknown): string {
  if (isRevisionConflict(status, body)) return 'This changed somewhere else while you were working on it. Refresh to see the latest version, then try again.';
  const words = body && typeof body === 'object' ? detailWords(body) : null;
  if (words) return words;
  if (status >= 500) return `Something went wrong on Basil's side (${status}). Try again in a moment.`;
  return `The request could not be completed (${status}).`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (!response.ok) {
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // A body that is not JSON is kept as it came, and never shown.
    }
    throw new ApiRequestError(response.status, readableRequestError(response.status, body), body);
  }
  return response.json() as Promise<T>;
}

export function hydrateBasilBoard(): Promise<BasilBoardHydration> {
  return requestJson<BasilBoardHydration>('/api/v1/basil-board/hydrate');
}

export function hydrateTodoWorkspace(
  sortBy: TodoSortBy = { column: 'created_at' },
  options: TodoWorkspacePageOptions = {},
): Promise<TodoWorkspaceHydration> {
  const query = new URLSearchParams({
    sort_by: sortBy.column,
    limit: String(options.limit ?? 50),
  });
  if (sortBy.direction) query.set('sort_direction', sortBy.direction);
  if (options.query) query.set('query', options.query);
  options.statuses?.forEach((status) => query.append('status', status));
  if (options.cursor) query.set('cursor', options.cursor);
  return requestJson<TodoWorkspaceHydration>(`/api/v1/todos/workspace?${query.toString()}`);
}

export function listTodoItems(
  status?: string,
  sortBy: TodoItemsSortBy = 'created_at',
): Promise<{ items: TodoItemDetail[]; next_cursor: string | null }> {
  const query = new URLSearchParams({ sort_by: sortBy });
  if (status) query.set('status', status);
  return requestJson(`/api/v1/todos/items?${query.toString()}`);
}

/** `today` is the local calendar day as `YYYY-MM-DD`: due dates are date-only, so the server compares days, not instants. */
export function getTodoBadgeCounts(today: string): Promise<TodoBadgeCounts> {
  return requestJson<TodoBadgeCounts>(`/api/v1/todos/badge-counts?today=${encodeURIComponent(today)}`);
}

interface AgentTaskHistorySummaryItem {
  id: string;
  status: string;
  origin_type?: string | null;
  verification_status?: string | null;
}

/** The active agent task chains from the same `/api/v1/agent-tasks/history` route Agent Tasks uses, so the Home board evaluates the exact same unarchived root-chain state. */
export async function getActiveAgentTasks(): Promise<{ agents: ActiveAgentTaskSummary[] }> {
  const response = await requestJson<{ agentTasks?: AgentTaskHistorySummaryItem[] }>(
    '/api/v1/agent-tasks/history?status=active&limit=300',
  );
  const items = Array.isArray(response?.agentTasks) ? response.agentTasks : [];
  return {
    agents: items.map((item) => ({
      id: item.id,
      status: item.verification_status === 'pending' ? 'processing' : item.status,
      root_task_id: item.id,
      origin_type: item.origin_type ?? null,
    })),
  };
}

export function getTodoAgentStatuses(todoIds: string[]): Promise<Record<string, unknown | null>> {
  if (todoIds.length === 0) return Promise.resolve({});
  return requestJson(`/api/v1/todos/agent-status?ids=${encodeURIComponent(todoIds.join(','))}`);
}

export function getConversationAgentStatuses(conversationIds: string[]): Promise<Record<string, unknown | null>> {
  if (conversationIds.length === 0) return Promise.resolve({});
  return requestJson(`/conversation/agent-status?ids=${encodeURIComponent(conversationIds.join(','))}`);
}

export function getTodoItem(todoId: string): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}`);
}

export function createTodoItem(body: {
  title: string;
  description?: string;
  notes?: string;
  responsibility?: string;
  priority?: string;
  due_at?: string | null;
  idempotency_key: string;
}): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>('/api/v1/todos/items', { method: 'POST', body: JSON.stringify(body) });
}

export function updateTodoItem(
  todoId: string,
  body: { expected_revision: number } & Record<string, unknown>,
): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function deleteTodoItem(todoId: string, expectedRevision: number): Promise<{ id: string }> {
  return requestJson<{ id: string }>(`/api/v1/todos/items/${encodeURIComponent(todoId)}`, {
    method: 'DELETE',
    body: JSON.stringify({ expected_revision: expectedRevision }),
  });
}

export function replaceTodoNotes(todoId: string, notes: string, expectedRevision: number): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/notes`, {
    method: 'PUT',
    body: JSON.stringify({ notes, expected_revision: expectedRevision }),
  });
}

export function addTodoReference(todoId: string, path: string, expectedRevision: number): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/references`, {
    method: 'POST',
    body: JSON.stringify({ path, expected_revision: expectedRevision }),
  });
}

export function removeTodoReference(
  todoId: string,
  referenceId: string,
  expectedRevision: number,
): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(
    `/api/v1/todos/items/${encodeURIComponent(todoId)}/references/${encodeURIComponent(referenceId)}`,
    {
      method: 'DELETE',
      body: JSON.stringify({ expected_revision: expectedRevision }),
    },
  );
}

export function acceptTodoCandidate(todoId: string, expectedRevision: number): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/accept`, {
    method: 'POST',
    body: JSON.stringify({ expected_revision: expectedRevision }),
  });
}

export function dismissTodoCandidate(todoId: string, expectedRevision: number): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/dismiss`, {
    method: 'POST',
    body: JSON.stringify({ expected_revision: expectedRevision }),
  });
}

export function completeTodoItem(todoId: string, expectedRevision: number): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/complete`, {
    method: 'POST',
    body: JSON.stringify({ expected_revision: expectedRevision }),
  });
}

export function reopenTodoItem(todoId: string, expectedRevision: number): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/reopen`, {
    method: 'POST',
    body: JSON.stringify({ expected_revision: expectedRevision }),
  });
}

export function cancelTodoItem(todoId: string, expectedRevision: number): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ expected_revision: expectedRevision }),
  });
}

export function setTodoItemStatus(
  todoId: string,
  status: TodoStatus,
  expectedRevision: number,
): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status, expected_revision: expectedRevision }),
  });
}

export function launchTodoWorker(todoId: string, expectedRevision: number): Promise<TodoWorkerLaunchResponse> {
  return requestJson<TodoWorkerLaunchResponse>(`/api/v1/todos/items/${encodeURIComponent(todoId)}/workers`, {
    method: 'POST',
    body: JSON.stringify({ expected_revision: expectedRevision }),
  });
}

export function promoteMeetingProposalToTodo(body: {
  meeting_id: string;
  filename: string;
  proposal_id: string;
  source_task: string;
  suggested_agent_task: string;
  why_basil_can_help?: string;
  source_context?: string | null;
}): Promise<TodoItemDetail> {
  return requestJson<TodoItemDetail>('/api/v1/todos/meeting-proposals/promote', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export interface SubmitHomeTurnPayload {
  content: string;
  displayMarkdown?: string;
  referencePaths?: string[];
  modelId?: string;
}

export function submitHomeTurn(payload: SubmitHomeTurnPayload): Promise<HomeTurnResponse> {
  return requestJson<HomeTurnResponse>('/api/v1/basil-board/home/turn', {
    method: 'POST',
    body: JSON.stringify({
      content: payload.content,
      display_prompt_markdown: payload.displayMarkdown ?? undefined,
      reference_paths: payload.referencePaths ?? [],
      model_id: payload.modelId ?? undefined,
    }),
  });
}

export function rerouteHomeInquiry(
  inquiryId: string,
  target: 'conversation' | 'agent_task',
): Promise<HomeTurnResponse> {
  return requestJson<HomeTurnResponse>(
    `/api/v1/basil-board/home/inquiries/${encodeURIComponent(inquiryId)}/reroute`,
    { method: 'POST', body: JSON.stringify({ route_kind: target }) },
  );
}

export function reconcileHomeTurn(messageId: string): Promise<HomeTurnResponse> {
  return requestJson<HomeTurnResponse>(`/api/v1/basil-board/home/turns/${messageId}`);
}

export function getReasoningModels(): Promise<{
  models: ReasoningModel[];
  current_model: string;
  api_models_enabled: boolean;
}> {
  return requestJson('/settings/api_models/reasoning');
}

export interface ConversationWidgetPreferences {
  default_conversation_only?: boolean;
}

export function getConversationWidgetSettings(): Promise<{
  status: string;
  settings: ConversationWidgetPreferences;
}> {
  return requestJson('/settings/conversation-widget');
}

export interface ConversationPageResponse {
  conversations: ConversationListItem[];
  has_more: boolean;
  next_cursor?: string | null;
}

export interface ListConversationPageOptions {
  query?: string;
  cursor?: string;
  limit?: number;
  filters?: ConversationFilterParams;
}

export function listConversationPage(
  options: ListConversationPageOptions = {},
): Promise<ConversationPageResponse> {
  const params = new URLSearchParams({ limit: String(options.limit ?? 30) });
  const query = options.query?.trim();
  if (query) params.set('query', query);
  if (options.cursor) params.set('cursor', options.cursor);
  for (const [key, value] of Object.entries(options.filters ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  return requestJson<ConversationPageResponse>(`/conversation/page?${params.toString()}`);
}

export interface ConversationHistoryResponse {
  conversation_id: string;
  messages: ConversationMessageItem[];
  created_at: string;
  updated_at: string;
  metadata: Record<string, unknown>;
}

export function getConversationMessages(conversationId: string): Promise<ConversationHistoryResponse> {
  return requestJson<ConversationHistoryResponse>(`/conversation/${encodeURIComponent(conversationId)}`);
}

export interface ConversationSearchMatches {
  tokens: string[];
  matched_message_ids: string[];
}

/** The messages of one conversation that contain the sidebar search phrase, oldest first. */
export function getConversationSearchMatches(
  conversationId: string,
  query: string,
): Promise<ConversationSearchMatches> {
  const params = new URLSearchParams({ query });
  return requestJson<ConversationSearchMatches>(
    `/conversation/${encodeURIComponent(conversationId)}/search-matches?${params.toString()}`,
  );
}

export function getConversationAgentTaskDetail(agentTaskId: string): Promise<AgentTaskDetail> {
  return requestJson<AgentTaskDetail>(`/api/v1/agent-tasks/${encodeURIComponent(agentTaskId)}`);
}

export function deleteConversation(conversationId: string): Promise<{ status: string; message: string }> {
  return requestJson<{ status: string; message: string }>(
    `/conversation/${encodeURIComponent(conversationId)}`,
    { method: 'DELETE' },
  );
}

export function listMeetings(): Promise<MeetingListItem[]> {
  return requestJson<MeetingListItem[]>('/meetings');
}

export function websocketUrl(): string {
  const wsBase = apiBaseUrl.replace(/^http/, 'ws');
  return `${wsBase}/ws`;
}
