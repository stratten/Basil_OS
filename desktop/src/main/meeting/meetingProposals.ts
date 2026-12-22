import type { BackendApiClient } from '../backend/backendApiClient';
import { decodeProposal, type MeetingActionProposalRecord } from './meetingAnalysisResult';

type JsonRecord = Record<string, unknown>;
type AgentStatus = 'capturing' | 'routing' | 'processing' | 'awaiting_user_input' | 'completed' | 'failed';
const AGENT_STATUSES = new Set<string>(['capturing', 'routing', 'processing', 'awaiting_user_input', 'completed', 'failed']);

interface TodoDetail {
  id: string;
  status: string;
  revision: number;
  workerAttempts: Array<{ agentTaskId: string; status: string }>;
}

function parseTodoDetail(raw: unknown): TodoDetail {
  const r = raw && typeof raw === 'object' ? (raw as JsonRecord) : {};
  if (typeof r.id !== 'string' || typeof r.status !== 'string' || typeof r.revision !== 'number') throw new Error('The To-Do response was malformed.');
  const attemptsRaw = Array.isArray(r.worker_attempts) ? r.worker_attempts : [];
  const workerAttempts = attemptsRaw
    .map((a) => (a && typeof a === 'object' ? (a as JsonRecord) : {}))
    .filter((a) => typeof a.agent_task_id === 'string' && typeof a.status === 'string')
    .map((a) => ({ agentTaskId: a.agent_task_id as string, status: a.status as string }));
  return { id: r.id, status: r.status, revision: r.revision, workerAttempts };
}

/** `MeetingActionProposalStore.mappedLiveStatus`. */
function mappedLiveStatus(workerStatus: string): AgentStatus {
  switch (workerStatus) {
    case 'capturing':
      return 'capturing';
    case 'routing':
      return 'routing';
    case 'processing':
    case 'awaiting_provider_delegation':
    case 'awaiting_delegated_agents':
    case 'paused':
      return 'processing';
    case 'awaiting_user_input':
    case 'needs_clarification':
      return 'awaiting_user_input';
    case 'completed':
      return 'completed';
    default:
      return 'failed';
  }
}

function isHandled(status: string): boolean {
  return status === 'submitted' || status === 'completed' || status === 'dismissed' || status === 'added_to_todos';
}

/**
 * Port of `MeetingActionProposalStore`: local proposal state for one opened analysis, persistence of each outcome to its analysis file, promotion to durable To-Dos, and live status of delegated agent tasks. `onChange` fires after every state change so the publisher can send a `proposalsDelta`.
 */
export class MeetingProposalStore {
  private readonly statuses = new Map<string, string>();
  private readonly drafts = new Map<string, string>();
  private readonly errors = new Map<string, string>();
  private readonly editingIds = new Set<string>();
  private readonly submittedTaskIds = new Map<string, string>();
  private readonly todoIds = new Map<string, string>();
  private readonly todoStatuses = new Map<string, string>();
  private readonly liveStatuses = new Map<string, AgentStatus>();
  private readonly taskIdToProposalId = new Map<string, string>();
  /** Proposals with a combine or split request in flight, so a second click cannot send it twice. */
  private readonly inFlight = new Set<string>();
  private disposed = false;

  constructor(
    readonly proposals: MeetingActionProposalRecord[],
    readonly meetingId: string | null,
    readonly filename: string | null,
    private readonly api: BackendApiClient,
    private readonly onChange: () => void,
  ) {
    for (const proposal of proposals) {
      if (proposal.submittedAgentTaskId) {
        this.submittedTaskIds.set(proposal.id, proposal.submittedAgentTaskId);
        this.taskIdToProposalId.set(proposal.submittedAgentTaskId, proposal.id);
      }
      if (proposal.todoId) this.todoIds.set(proposal.id, proposal.todoId);
    }
  }

  dispose(): void {
    this.disposed = true;
  }

  private changed(): void {
    if (!this.disposed) this.onChange();
  }

  private find(proposalId: string): MeetingActionProposalRecord | undefined {
    return this.proposals.find((proposal) => proposal.id === proposalId);
  }

  effectiveStatus(proposal: MeetingActionProposalRecord): string {
    return this.statuses.get(proposal.id) ?? proposal.executionStatus;
  }

  currentPrompt(proposal: MeetingActionProposalRecord): string {
    return this.drafts.get(proposal.id) ?? proposal.suggestedAgentTask;
  }

  private canSubmit(proposal: MeetingActionProposalRecord): boolean {
    const status = this.effectiveStatus(proposal);
    return proposal.combinedIntoId === null && this.currentPrompt(proposal).trim() !== '' && !this.todoIds.has(proposal.id) && (status === 'proposed' || status === 'failed');
  }

  private canStart(proposal: MeetingActionProposalRecord): boolean {
    const status = this.effectiveStatus(proposal);
    return proposal.combinedIntoId === null && this.currentPrompt(proposal).trim() !== '' && (status === 'proposed' || status === 'failed');
  }

  /** An original that was combined is represented by its combination, so it is never acted on, counted, or added in bulk by itself. */
  get activeProposals(): MeetingActionProposalRecord[] {
    return this.proposals.filter((proposal) => proposal.combinedIntoId === null && !isHandled(this.effectiveStatus(proposal)));
  }

  /** True while nothing has been done with the proposal, so it can still be folded into a combination. */
  private canCombine(proposal: MeetingActionProposalRecord): boolean {
    return (
      this.effectiveStatus(proposal) === 'proposed'
      && !this.todoIds.has(proposal.id)
      && !this.submittedTaskIds.has(proposal.id)
      && proposal.combinedIntoId === null
      && proposal.combinedFromIds.length === 0
    );
  }

  /** `MeetingBridgePublisher.buildProposals`. */
  buildDtos(): JsonRecord[] {
    return this.proposals.map((proposal) => ({
      id: proposal.id,
      sourceActionItemIndex: proposal.sourceActionItemIndex,
      sourceActionItemIndexes: proposal.sourceActionItemIndexes,
      sourceTask: proposal.sourceTask,
      sourceContext: proposal.sourceContext,
      sourceTimestamp: proposal.sourceTimestamp,
      sourceSpeaker: proposal.sourceSpeaker,
      suggestedAgentTask: proposal.suggestedAgentTask,
      capabilityType: proposal.capabilityType,
      confidence: proposal.confidence,
      whyBasilCanHelp: proposal.whyBasilCanHelp,
      missingInformation: proposal.missingInformation,
      requiresUserConfirmation: proposal.requiresUserConfirmation,
      executionMode: proposal.executionMode,
      workspaceSource: proposal.workspaceSource,
      executionStatus: this.effectiveStatus(proposal),
      submittedAgentTaskId: this.submittedTaskIds.get(proposal.id) ?? null,
      todoId: this.todoIds.get(proposal.id) ?? null,
      todoStatus: this.todoStatuses.get(proposal.id) ?? null,
      lastError: this.errors.get(proposal.id) ?? null,
      isEditingDraft: this.editingIds.has(proposal.id),
      draftPrompt: this.currentPrompt(proposal),
      liveAgentStatus: this.liveStatuses.get(proposal.id) ?? null,
      relatedGroupLabel: proposal.relatedGroupLabel,
      combinedFromIds: proposal.combinedFromIds,
      combinedIntoId: proposal.combinedIntoId,
    }));
  }

  updateDraft(proposalId: string, draft: string): void {
    const proposal = this.find(proposalId);
    if (!proposal) return;
    this.drafts.set(proposal.id, draft);
    this.changed();
  }

  setEditing(proposalId: string, editing: boolean): void {
    const proposal = this.find(proposalId);
    if (!proposal) return;
    if (editing) this.editingIds.add(proposal.id);
    else this.editingIds.delete(proposal.id);
    this.changed();
  }

  async submit(proposalId: string): Promise<void> {
    const proposal = this.find(proposalId);
    if (proposal) await this.performAction(proposal, 'addToTodos', true);
  }

  async startNow(proposalId: string): Promise<void> {
    const proposal = this.find(proposalId);
    if (!proposal || !this.canStart(proposal)) return;
    await this.performAction(proposal, 'startNow', true);
  }

  async submitAllEligible(): Promise<void> {
    if (this.meetingId === null || this.filename === null) return;
    const eligible = this.proposals.filter((proposal) => this.canSubmit(proposal));
    for (const proposal of eligible) {
      this.statuses.set(proposal.id, 'submitting');
      this.errors.delete(proposal.id);
    }
    this.changed();
    for (const proposal of eligible) await this.performAction(proposal, 'addToTodos', false);
  }

  private async performAction(proposal: MeetingActionProposalRecord, action: 'addToTodos' | 'startNow', setPendingState: boolean): Promise<void> {
    const { meetingId, filename } = this;
    if (meetingId === null || filename === null) return;
    if (setPendingState) {
      this.statuses.set(proposal.id, action === 'startNow' ? 'starting' : 'submitting');
      this.errors.delete(proposal.id);
      this.changed();
    }
    try {
      const promoted = parseTodoDetail(
        await this.api.postJson('/api/v1/todos/meeting-proposals/promote', {
          meeting_id: meetingId,
          filename,
          proposal_id: proposal.id,
          source_task: proposal.sourceTask,
          suggested_agent_task: this.currentPrompt(proposal).trim(),
          why_basil_can_help: proposal.whyBasilCanHelp,
          source_context: proposal.sourceContext,
        }, 180_000),
      );
      this.todoIds.set(proposal.id, promoted.id);
      this.todoStatuses.set(proposal.id, promoted.status);
      if (action === 'addToTodos') {
        this.statuses.set(proposal.id, 'added_to_todos');
        const stale = this.submittedTaskIds.get(proposal.id);
        if (stale) {
          this.submittedTaskIds.delete(proposal.id);
          this.taskIdToProposalId.delete(stale);
        }
        this.liveStatuses.delete(proposal.id);
        this.persist(proposal, 'added_to_todos', null, promoted.id);
      } else {
        const launched = await this.launchWorkerIfNeeded(promoted);
        this.applyWorkerAttempt(launched.item, launched.agentTaskId, proposal.id);
        this.todoStatuses.set(proposal.id, launched.item.status);
        const persisted = launched.item.status === 'completed' || launched.item.workerAttempts.at(-1)?.status === 'completed' ? 'completed' : 'submitted';
        this.statuses.set(proposal.id, persisted);
        this.persist(proposal, persisted, this.submittedTaskIds.get(proposal.id) ?? null, promoted.id);
      }
    } catch (err) {
      this.statuses.set(proposal.id, 'failed');
      this.errors.set(proposal.id, err instanceof Error ? err.message : String(err));
      this.persist(proposal, 'failed', this.submittedTaskIds.get(proposal.id) ?? null, this.todoIds.get(proposal.id) ?? null);
    }
    this.changed();
  }

  private async launchWorkerIfNeeded(promoted: TodoDetail): Promise<{ item: TodoDetail; agentTaskId: string }> {
    switch (promoted.status) {
      case 'open': {
        const raw = (await this.api.postJson(`/api/v1/todos/items/${encodeURIComponent(promoted.id)}/workers`, { expected_revision: promoted.revision }, 180_000)) as JsonRecord;
        if (typeof raw.agent_task_id !== 'string') throw new Error('The To-Do worker response was malformed.');
        return { item: parseTodoDetail(raw.item), agentTaskId: raw.agent_task_id };
      }
      case 'in_progress':
      case 'ready_for_review':
      case 'completed': {
        const attempt = promoted.workerAttempts.at(-1);
        if (!attempt) throw new Error(`This To-Do cannot be started because it is ${promoted.status}.`);
        return { item: promoted, agentTaskId: attempt.agentTaskId };
      }
      default:
        throw new Error(`This To-Do cannot be started because it is ${promoted.status}.`);
    }
  }

  private applyWorkerAttempt(detail: TodoDetail, agentTaskId: string, proposalId: string): void {
    const workerStatus = detail.workerAttempts.find((attempt) => attempt.agentTaskId === agentTaskId)?.status ?? 'processing';
    const stale = this.submittedTaskIds.get(proposalId);
    if (stale && stale !== agentTaskId) this.taskIdToProposalId.delete(stale);
    this.submittedTaskIds.set(proposalId, agentTaskId);
    this.taskIdToProposalId.set(agentTaskId, proposalId);
    this.liveStatuses.set(proposalId, mappedLiveStatus(workerStatus));
  }

  private proposalsPath(): string | null {
    const { meetingId, filename } = this;
    if (meetingId === null || filename === null) return null;
    return `/meetings/${encodeURIComponent(meetingId)}/analyses/${encodeURIComponent(filename)}/proposals`;
  }

  private failAll(ids: string[], err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    for (const id of ids) this.errors.set(id, message);
    this.changed();
  }

  /** Folds two or more untouched proposals into one new proposal, which is saved with the analysis. The originals stay in the list, marked as combined, so they can be split back out. */
  async combine(proposalIds: string[], title: string | null): Promise<void> {
    const base = this.proposalsPath();
    if (base === null) return;
    const selected = proposalIds.map((id) => this.find(id));
    if (selected.length < 2 || selected.some((proposal) => proposal === undefined) || new Set(proposalIds).size !== proposalIds.length) return;
    const chosen = selected as MeetingActionProposalRecord[];
    if (chosen.some((proposal) => this.inFlight.has(proposal.id))) return;
    for (const id of proposalIds) this.errors.delete(id);
    if (!chosen.every((proposal) => this.canCombine(proposal))) {
      this.failAll(proposalIds, new Error('Only suggested actions that have not been added to To-Dos, started, or dismissed can be combined.'));
      return;
    }
    for (const id of proposalIds) this.inFlight.add(id);
    try {
      const raw = await this.api.postJson(`${base}/combine`, {
        items: chosen.map((proposal) => ({ proposal_id: proposal.id, suggested_agent_task: this.currentPrompt(proposal) })),
        title: title !== null && title.trim() !== '' ? title.trim() : null,
      }, 60_000);
      if (!raw || typeof raw !== 'object') throw new Error('The combine response was malformed.');
      const combined = decodeProposal(raw as JsonRecord, 'combined');
      const at = Math.min(...chosen.map((proposal) => this.proposals.indexOf(proposal)));
      this.proposals.splice(at, 0, combined);
      for (const proposal of chosen) proposal.combinedIntoId = combined.id;
      this.changed();
    } catch (err) {
      this.failAll(proposalIds, err);
    } finally {
      for (const id of proposalIds) this.inFlight.delete(id);
    }
  }

  /** Removes a combination and brings its originals back as separate proposals. Refused once the combination has a To-Do or a running task. */
  async split(combinedId: string): Promise<void> {
    const base = this.proposalsPath();
    const combined = this.find(combinedId);
    if (base === null || !combined || combined.combinedFromIds.length === 0 || this.inFlight.has(combined.id)) return;
    this.errors.delete(combined.id);
    if (this.todoIds.has(combined.id) || this.submittedTaskIds.has(combined.id)) {
      this.failAll([combined.id], new Error('A combination that already has a To-Do or a running task cannot be split.'));
      return;
    }
    this.inFlight.add(combined.id);
    try {
      await this.api.postJson(`${base}/${encodeURIComponent(combined.id)}/split`, {}, 60_000);
      const at = this.proposals.indexOf(combined);
      if (at >= 0) this.proposals.splice(at, 1);
      for (const proposal of this.proposals) if (proposal.combinedIntoId === combined.id) proposal.combinedIntoId = null;
      for (const map of [this.statuses, this.drafts, this.errors, this.submittedTaskIds, this.todoIds, this.todoStatuses, this.liveStatuses]) map.delete(combined.id);
      this.editingIds.delete(combined.id);
      this.changed();
    } catch (err) {
      this.failAll([combined.id], err);
    } finally {
      this.inFlight.delete(combined.id);
    }
  }

  dismiss(proposalId: string): void {
    const proposal = this.find(proposalId);
    if (!proposal) return;
    this.statuses.set(proposal.id, 'dismissed');
    this.editingIds.delete(proposal.id);
    this.persist(proposal, 'dismissed', null);
    this.changed();
  }

  restore(proposalId: string): void {
    const proposal = this.find(proposalId);
    if (!proposal) return;
    this.statuses.set(proposal.id, 'proposed');
    this.submittedTaskIds.delete(proposal.id);
    this.liveStatuses.delete(proposal.id);
    this.persist(proposal, 'proposed', null);
    this.changed();
  }

  /** Best-effort: a failure is logged and never surfaces in the UI. */
  private persist(proposal: MeetingActionProposalRecord, status: string, agentTaskId: string | null, todoId: string | null = null): void {
    const { meetingId, filename } = this;
    if (meetingId === null || filename === null) return;
    const path = `/meetings/${encodeURIComponent(meetingId)}/analyses/${encodeURIComponent(filename)}/proposals/${encodeURIComponent(proposal.id)}`;
    void this.api.putJson(path, { execution_status: status, submitted_agent_task_id: agentTaskId, todo_id: todoId }).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.warn('[BasilDesktop] Failed to persist proposal outcome:', err instanceof Error ? err.message : String(err));
    });
  }

  /** On open, fetch each linked To-Do's status and each delegated task's status; every request is independent. */
  async refreshLinkedWorkStatuses(): Promise<void> {
    for (const proposal of this.proposals) {
      const todoId = this.todoIds.get(proposal.id);
      if (todoId) await this.refreshTodoStatus(proposal.id, todoId);
      const taskId = this.submittedTaskIds.get(proposal.id);
      if (taskId && !this.liveStatuses.has(proposal.id)) {
        try {
          const detail = (await this.api.getJson(`/api/v1/agent-tasks/${encodeURIComponent(taskId)}`)) as JsonRecord;
          if (typeof detail.status === 'string' && AGENT_STATUSES.has(detail.status)) {
            this.liveStatuses.set(proposal.id, detail.status as AgentStatus);
            this.changed();
          }
        } catch {
          // A missing task leaves the row without a live status.
        }
      }
    }
  }

  private async refreshTodoStatus(proposalId: string, todoId: string): Promise<void> {
    try {
      const detail = parseTodoDetail(await this.api.getJson(`/api/v1/todos/items/${encodeURIComponent(todoId)}`));
      this.todoStatuses.set(proposalId, detail.status);
      this.changed();
    } catch {
      // A missing To-Do leaves the row without a To-Do status.
    }
  }

  /** `handleAgentEvent`: routes agent-task progress, results, and checkpoints back to the proposal that started the task. */
  handleBackendEvent(eventType: string, json: JsonRecord): void {
    const taskId = typeof json.agent_task_id === 'string' ? json.agent_task_id : null;
    const proposalId = taskId ? this.taskIdToProposalId.get(taskId) : undefined;
    if (!proposalId) return;
    switch (eventType) {
      case 'agent_task_progress':
        if (json.status === 'started') {
          this.liveStatuses.set(proposalId, 'processing');
          this.changed();
        }
        break;
      case 'agent_task_result': {
        const needsClarification = json.requires_clarification === true || json.needs_clarification === true;
        this.liveStatuses.set(proposalId, needsClarification ? 'awaiting_user_input' : json.success === true ? 'completed' : 'failed');
        this.changed();
        const todoId = this.todoIds.get(proposalId);
        if (todoId) void this.refreshTodoStatus(proposalId, todoId);
        break;
      }
      case 'checkpoint_waiting':
        this.liveStatuses.set(proposalId, 'awaiting_user_input');
        this.changed();
        break;
      case 'checkpoint_resumed':
        this.liveStatuses.set(proposalId, 'processing');
        this.changed();
        break;
      default:
        break;
    }
  }
}
