"""Pydantic models for agent task route modules."""

from datetime import datetime
from typing import Any, Dict, List, Literal, Optional, overload

from pydantic import BaseModel, ConfigDict, Field, field_serializer


class LocalPreviewFeedbackPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_artifact_id: str = Field(min_length=1, max_length=256)
    mode: Literal["static", "devServer"]
    preview_url: str = Field(min_length=1, max_length=2_048)
    location_status: Literal["current", "fallback"]
    screenshot_path: Optional[str] = Field(default=None, max_length=4_096)
    console_evidence: str = Field(default="", max_length=8_000)
    session_id: Optional[str] = Field(default=None, max_length=128)
    session_status: Optional[Literal["starting", "running", "stopped", "error", "denied"]] = None


class AgentExecutionOptionsPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    skip_skill_check: bool = False
    skip_standing_rules: bool = False
    ephemeral_if_read_only: bool = False
    surface_context: Optional[Dict[str, Any]] = None
    # When set on a surface request, the run may steer and query the view but may not start agents or use other tools until the user confirms.
    confirm_before_delegating: bool = False
    # Set when the user approved a delegation proposal, which lifts the gate for this run.
    delegation_confirmed: bool = False


class AgentTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    agent_task: str
    display_prompt_markdown: Optional[str] = None
    clarification_agent_task: Optional[str] = None
    agent_task_id: Optional[str] = None  # For clarifications, pass the original AgentTask ID
    root_task_id: Optional[str] = None  # Explicit root task ID for follow-up chains
    previous_task_id: Optional[str] = None  # Immediate predecessor task ID for follow-up turns
    reference_paths: Optional[List[str]] = None  # File/folder paths dropped as context
    local_preview_feedback: Optional[LocalPreviewFeedbackPayload] = None
    model_id: Optional[str] = None  # Override the default reasoning model for this request
    # Reusable request-level execution flags (e.g., surface-steering fast path with automatic full-pipeline re-engagement).
    execution_options: Optional[AgentExecutionOptionsPayload] = None
    # TEST-ONLY: per-run approval-policy override (approval_mode/timeout_behavior/etc.).
    # Normal UI flows never set this; absent == saved-preferences behavior.
    approval_policy_override: Optional[Dict[str, Any]] = None


class AgentTaskProcessingResponse(BaseModel):
    success: bool
    operation: str
    confidence: float
    reasoning: str
    message: str
    processing_time: float
    agent_task_id: Optional[str] = None  # Include agent_task_id for clarifications


class AgentTaskClarificationRequest(BaseModel):
    agent_task_id: str
    clarification_text: str


class AgentTaskClarificationResponse(BaseModel):
    success: bool
    agent_task_id: str
    message: str
    error: Optional[str] = None


class ScheduledAgentTaskCreateRequest(BaseModel):
    title: str
    agent_task_text: str
    schedule_type: str  # one_time | recurring
    schedule_config: Dict[str, Any]
    timezone: str = "UTC"
    source_type: str = "manual"
    is_active: bool = True
    # Absolute filesystem paths attached as context for every scheduled run.
    # Mirrors AgentTaskRequest.reference_paths and is forwarded into
    # process_agent_task_direct(reference_paths=...) at execution time.
    reference_paths: Optional[List[str]] = None
    # Connections (MCP) ids every scheduled run is tied to. The agent is told to use exactly these, and a run fails with a clear message when one is removed, switched off, or needs signing in again. Tool approval policy is unchanged.
    connection_ids: Optional[List[str]] = None
    # Reasoning model every scheduled run uses. Omit or leave empty to use the default reasoning model.
    model_id: Optional[str] = None
    # Whether each run starts its own task or continues one conversation, and when that conversation rolls over. Omit for independent runs.
    chain_config: Optional[Dict[str, Any]] = None


class ScheduledAgentTaskUpdateRequest(BaseModel):
    title: Optional[str] = None
    agent_task_text: Optional[str] = None
    schedule_type: Optional[str] = None
    schedule_config: Optional[Dict[str, Any]] = None
    timezone: Optional[str] = None
    is_active: Optional[bool] = None
    # Replaces the stored list wholesale on each PATCH. Send an empty
    # array to clear all attachments; omit the field to leave them
    # unchanged (handled via exclude_none in the route).
    reference_paths: Optional[List[str]] = None
    # Replaces the stored connection ids wholesale. Send an empty array to remove every tag; omit the field to leave them unchanged.
    connection_ids: Optional[List[str]] = None
    # Omit to leave the model unchanged; send an empty string to go back to the default reasoning model.
    model_id: Optional[str] = None
    # Replaces the chain settings wholesale. Omit to leave them unchanged; send {"mode": "independent"} to stop chaining.
    chain_config: Optional[Dict[str, Any]] = None


class ScheduleInterpretationRequest(BaseModel):
    prompt: str
    context_id: Optional[str] = None
    # IANA timezone name (e.g. "America/New_York") for the user's local zone.
    # The result widget always sends the form's currently-selected timezone
    # (which itself defaults to the user's browser-detected IANA zone via
    # Intl.DateTimeFormat().resolvedOptions().timeZone). When omitted, the
    # service falls back to host autodetection so callers like the voice
    # agent-task tool still get correct local-time interpretation without
    # having to know the user's zone themselves. This is what prevents
    # requests like "every day at 8pm" from triggering an unnecessary
    # clarification round-trip purely about timezone.
    user_timezone: Optional[str] = None


class ScheduleInterpretationResponse(BaseModel):
    success: bool
    title: Optional[str] = None
    agent_task_text: Optional[str] = None
    schedule_type: Optional[str] = None
    schedule_config: Optional[Dict[str, Any]] = None
    timezone: Optional[str] = None
    source_type: str = "smart"
    is_active: bool = True
    needs_user_confirmation: bool = False
    clarification_question: Optional[str] = None
    context_id: Optional[str] = None
    error: Optional[str] = None


class ScheduledAgentTaskRunNowResponse(BaseModel):
    success: bool
    run_id: Optional[str] = None
    error: Optional[str] = None


class ScheduledAgentTaskRunItem(BaseModel):
    id: str
    scheduled_agent_task_id: str
    agent_task_id: Optional[str] = None
    scheduled_for: str
    started_at: Optional[str] = None
    completed_at: Optional[str] = None
    status: str
    error_message: Optional[str] = None
    # A note that is not an error, for example that the chosen model was unavailable and the default model ran instead.
    notice: Optional[str] = None
    # The executed agent task's own status and outcome (``success`` | ``partial`` | ``failed``), so a run is drawn exactly like any agent task. None until the run has an agent task.
    agent_task_status: Optional[str] = None
    outcome: Optional[str] = None
    # ``pending`` while the task's outcome is still being verified.
    verification_status: Optional[str] = None


class ScheduledActiveRunItem(BaseModel):
    """Currently in-flight scheduled run, joined to its parent agent task for label."""

    run_id: str
    scheduled_agent_task_id: str
    agent_task_id: Optional[str] = None
    scheduled_for: str
    started_at: Optional[str] = None
    title: str
    agent_task_text: str
    # Status of the executed agent task, e.g. ``awaiting_user_input`` while it waits for an approval; None until the run has an agent task.
    agent_task_status: Optional[str] = None
    # The task's outcome (``success`` | ``partial`` | ``failed``) and whether it is still being verified, for drawing a finished-but-unverified run.
    outcome: Optional[str] = None
    verification_status: Optional[str] = None


class ScheduledAgentTaskItem(BaseModel):
    id: str
    title: str
    agent_task_text: str
    schedule_type: str
    schedule_config: Dict[str, Any]
    timezone: str
    is_active: bool
    source_type: str
    reference_paths: List[str] = []
    connection_ids: List[str] = []
    # None means the schedule uses the default reasoning model.
    model_id: Optional[str] = None
    chain_config: Dict[str, Any] = {"mode": "independent"}
    next_run_at: Optional[str] = None
    last_run_at: Optional[str] = None
    last_status: Optional[str] = None
    created_at: str
    updated_at: str
    run_count: int = 0
    last_scheduled_for: Optional[str] = None


class ScheduledAgentTaskListResponse(BaseModel):
    agent_tasks: List[ScheduledAgentTaskItem]


@overload
def serialize_datetime_with_z(dt: datetime) -> str:
    ...


@overload
def serialize_datetime_with_z(dt: None) -> None:
    ...


def serialize_datetime_with_z(dt: Optional[datetime]) -> Optional[str]:
    """Serialize datetime with 'Z' suffix for Swift ISO8601DateFormatter compatibility."""
    if dt is None:
        return None
    return dt.isoformat() + "Z"


class AgentTaskListItem(BaseModel):
    """Summary item for agent_task history list."""
    id: str
    original_prompt: str
    title: Optional[str] = None
    result_preview: Optional[str] = None
    timestamp: datetime
    status: str
    outcome: Optional[str] = None
    result_severity: Optional[str] = None
    verification_status: Optional[str] = None
    file_count: int = 0
    app_name: Optional[str] = None
    follow_up_count: int = 0  # Number of follow-up agent tasks in the chain
    origin_type: Optional[str] = None  # NULL | 'conversation' | 'scheduled_task'
    origin_id: Optional[str] = None
    is_scheduled_run: bool = False
    scheduled_agent_task_id: Optional[str] = None
    scheduled_agent_task_title: Optional[str] = None
    archived_at: Optional[datetime] = None  # Set when the chain is archived; NULL otherwise
    checklist_done: int = 0  # Done items of the chain's checklist; with checklist_total drives the sidebar badge
    checklist_total: int = 0  # Items counted by the checklist (archived and dropped items excluded); 0 when the chain has none
    checklist_waiting_user: int = 0  # Open items waiting on the user; the sidebar shows it beside the done and total counts

    @field_serializer('timestamp')
    def serialize_timestamp(self, timestamp: datetime) -> str:
        return serialize_datetime_with_z(timestamp)

    @field_serializer('archived_at')
    def serialize_archived_at(self, archived_at: Optional[datetime]) -> Optional[str]:
        return serialize_datetime_with_z(archived_at) if archived_at else None


class AgentTaskHistoryResponse(BaseModel):
    """Response for agent_task history list."""
    agentTasks: List[AgentTaskListItem]
    total_count: int
    has_more: bool


class AgentTaskSearchMatchesResponse(BaseModel):
    """The words of a sidebar search and the turns of one chain that contain them."""
    tokens: List[str]
    matched_turn_ids: List[str]


class PendingFollowUpItem(BaseModel):
    """Soonest still-scheduled follow-up check for one Agent Task chain."""
    root_task_id: str
    due_at: str


class PendingFollowUpsResponse(BaseModel):
    """Every Agent Task chain that is currently waiting on a scheduled follow-up check."""
    follow_ups: List[PendingFollowUpItem] = []


class ActiveWaitItem(BaseModel):
    """One Agent Task that is waiting inside its running turn before it checks again."""
    agent_task_id: str
    resume_at_epoch_ms: int
    reason: str = ""


class ActiveWaitsResponse(BaseModel):
    """Every in-run wait in progress, so a window that missed the start event can still show the countdown."""
    waits: List[ActiveWaitItem] = []


class ActiveConnectionStateItem(BaseModel):
    """Live model-silence or reconnection status for one running Agent Task."""
    agent_task_id: str
    state: str
    model_label: str = ""
    started_at_epoch_ms: int
    attempt: int = 0
    next_retry_at_epoch_ms: Optional[int] = None
    deadline_at_epoch_ms: Optional[int] = None
    fallback_model_label: Optional[str] = None
    reason: str = ""


class ActiveConnectionStatesResponse(BaseModel):
    """Every active model-silence or reconnection state, so windows opened or reconnected mid-stall hydrate immediately."""
    states: List[ActiveConnectionStateItem] = []


class CancelPendingFollowUpsResponse(BaseModel):
    """Outcome of the user stopping a chain's scheduled follow-up checks."""
    success: bool = True
    canceled_count: int = 0


class CheckFollowUpNowResponse(BaseModel):
    """Outcome of the user asking a chain's next scheduled follow-up check to run now."""
    success: bool = True
    brought_forward: int = 0


class AgentTaskArtifactPreviewResponse(BaseModel):
    """Selected preview capability for one local Agent Task artifact."""

    capability: Literal["supported", "unsupported", "unknown"] = "unknown"
    kind: Optional[str] = None


class AgentTaskArtifactVerificationResponse(BaseModel):
    """Selected verification state for one local Agent Task artifact."""

    status: Literal["not_applicable", "pending", "verified", "failed", "unknown"] = "unknown"
    summary: Optional[str] = None


class AgentTaskArtifactReviewResponse(BaseModel):
    """Selected durable revision presentation for one local Agent Task artifact."""

    revision: Optional[int] = Field(default=None, ge=1)
    revision_count: int = Field(default=0, ge=0)
    kind: Optional[
        Literal["markdown", "html", "text", "code", "json", "yaml", "xml", "pdf", "unsupported"]
    ] = None
    snapshot_status: Literal["available", "unchanged", "unavailable"] = "unavailable"
    unavailable_reason: Optional[str] = Field(default=None, max_length=160)


class AgentTaskArtifactResponse(BaseModel):
    """Presentation-safe artifact metadata derived from a task file record."""

    artifact_id: str
    display_name: str
    local_path: Optional[str] = None
    artifact_kind: Literal["file", "directory", "unknown"] = "unknown"
    operation: Optional[str] = None
    lifecycle: Literal["discovered", "ready", "verified", "failed", "unavailable"]
    source_timeline_entry_id: Optional[str] = None
    source_step_id: Optional[str] = None
    preview: AgentTaskArtifactPreviewResponse
    verification: AgentTaskArtifactVerificationResponse
    review: Optional[AgentTaskArtifactReviewResponse] = None


class AgentTaskArtifactRevisionItemResponse(BaseModel):
    """One metadata-only revision row, newest-first, owned by one task."""

    revision: int = Field(ge=1)
    display_name: str
    content_kind: Literal["markdown", "html", "text", "code", "json", "yaml", "xml"]
    byte_count: int = Field(ge=0)
    created_at: datetime

    @field_serializer('created_at')
    def serialize_created_at(self, created_at: datetime) -> str:
        return serialize_datetime_with_z(created_at)


class AgentTaskArtifactRevisionListResponse(BaseModel):
    """Newest-first revision metadata for one task-owned artifact."""

    revisions: List[AgentTaskArtifactRevisionItemResponse] = Field(default_factory=list)


class AgentTaskArtifactRevisionContentResponse(BaseModel):
    """One bounded text snapshot owned by one Agent Task."""

    revision: int = Field(ge=1)
    display_name: str
    content_kind: Literal["markdown", "html", "text", "code", "json", "yaml", "xml"]
    byte_count: int = Field(ge=0)
    created_at: datetime
    content: str
    content_sha256: str

    @field_serializer('created_at')
    def serialize_created_at(self, created_at: datetime) -> str:
        return serialize_datetime_with_z(created_at)


class AgentTaskPresentationWorkflowResponse(BaseModel):
    """Optional finalizer workflow counts selected for compact presentation."""

    total_steps: Optional[int] = None
    completed_steps: Optional[int] = None


class DelegatedProviderReportCardResponse(BaseModel):
    """Compact, presentation-safe derived status for one delegated provider run."""

    delegated_agent_run_id: str
    run_status: Literal["admitted", "running", "idle", "waiting_user_input", "waiting_permission", "supervision_due", "canceling", "interrupted", "settled", "failed", "canceled"]
    run_revision: int = Field(ge=0)
    capture_state: Literal["available", "unavailable"]
    evidence_count: int = Field(ge=0)
    latest_summary: Optional[str] = Field(default=None, max_length=160)
    verification_state: Literal["not_applicable", "pending", "verified", "verification_mismatch", "unavailable"]


class DelegatedProviderReportCardsResponse(BaseModel):
    """Selected delegated-provider cards owned by one displayed Agent Task turn."""

    items: List[DelegatedProviderReportCardResponse] = Field(default_factory=list)


class AgentTaskPresentationSummaryResponse(BaseModel):
    """Compact, presentation-safe durable summary for one Agent Task."""

    agent_task_id: str
    lifecycle: str
    latest_activity: Optional[str] = None
    workflow: AgentTaskPresentationWorkflowResponse = Field(default_factory=AgentTaskPresentationWorkflowResponse)
    artifacts: List[AgentTaskArtifactResponse] = Field(default_factory=list)
    artifact_count: int = 0
    verification_status: Literal["pending", "resolved", "unknown"] = "unknown"
    requires_user_attention: bool
    delegated_provider_report_cards: DelegatedProviderReportCardsResponse = Field(default_factory=DelegatedProviderReportCardsResponse)


class AgentTaskFileArtifactResponse(BaseModel):
    """A filesystem artifact reported by an agent task."""
    name: str = ""
    path: str = ""
    operation: str = ""
    source_path: Optional[str] = None
    kind: Optional[str] = None
    artifact: Optional[AgentTaskArtifactResponse] = None


class RetryAgentTaskRequest(BaseModel):
    """Optional retry override. Omitted/`None` preserves the original attempt's model."""
    model_id: Optional[str] = None


class ConnectionReferenceResponse(BaseModel):
    """A connection a run was told to use. ``name`` is the connection's current name, or null when it has since been removed. ``server_url`` and ``icon_data_url`` let the chip draw the connection's icon: the icon the person chose or the server advertises, as a checked data URL, and the address a client recognizes a known service by."""

    id: str
    name: Optional[str] = None
    server_url: Optional[str] = None
    icon_data_url: Optional[str] = None


class AgentTaskChainItem(BaseModel):
    """A single item in a agent_task chain (parent or follow-up)."""
    id: str
    original_prompt: str
    display_prompt_markdown: Optional[str] = None
    timestamp: datetime
    status: str
    outcome: Optional[str] = None
    result_severity: Optional[str] = None
    verification_status: Optional[str] = None
    # Short next requests the verifier offered for a clean success; empty for older or non-success results.
    suggested_follow_ups: List[str] = []
    result_message: Optional[str] = None
    files: List[AgentTaskFileArtifactResponse] = []
    agent_task_presentation_summary: Optional[AgentTaskPresentationSummaryResponse] = None
    reference_paths: List[str] = []
    # Connections (MCP) this turn was told to use, for example a scheduled task's tagged connections. Shown beside the reference files.
    connection_references: List[ConnectionReferenceResponse] = []
    root_task_id: Optional[str] = None
    previous_task_id: Optional[str] = None
    chain_sequence_number: int = 0
    error_message: Optional[str] = None
    execution_timeline: Optional[List[Dict[str, Any]]] = None
    # False when `execution_timeline` holds only the entries needed up front (decisions, commands, final summary, artifacts); the rest is served by GET /{agent_task_id}/execution-timeline.
    timeline_complete: bool = True
    thinking_history: List[Dict[str, Any]] = []
    reasoning_fallback_model_used: Optional[str] = None
    model_used: Optional[str] = None
    model_id: Optional[str] = None
    # Who started this turn: NULL for a user turn, 'agent_follow_up' when Basil continued the task on its own (outcome-check gap or a scheduled check-in).
    origin_type: Optional[str] = None
    origin_id: Optional[str] = None

    @field_serializer('timestamp')
    def serialize_timestamp(self, timestamp: datetime) -> str:
        return serialize_datetime_with_z(timestamp)


class AgentTaskDetailResponse(BaseModel):
    """Full details for a single agent_task including follow-up chain."""
    id: str
    original_prompt: str
    transcribed_prompt: str
    display_prompt_markdown: Optional[str] = None
    title: Optional[str] = None
    origin_type: Optional[str] = None
    origin_id: Optional[str] = None
    timestamp: datetime
    status: str
    outcome: Optional[str] = None
    result_severity: Optional[str] = None
    verification_status: Optional[str] = None
    # Short next requests the verifier offered for a clean success; empty for older or non-success results.
    suggested_follow_ups: List[str] = []
    result_message: Optional[str] = None
    app_name: Optional[str] = None
    window_title: Optional[str] = None
    files: List[AgentTaskFileArtifactResponse] = []
    agent_task_presentation_summary: Optional[AgentTaskPresentationSummaryResponse] = None
    reference_paths: List[str] = []
    # Connections (MCP) this turn was told to use, for example a scheduled task's tagged connections. Shown beside the reference files.
    connection_references: List[ConnectionReferenceResponse] = []
    root_task_id: Optional[str] = None
    previous_task_id: Optional[str] = None
    follow_ups: List[AgentTaskChainItem] = []
    error_message: Optional[str] = None
    execution_timeline: Optional[List[Dict[str, Any]]] = None
    # False when `execution_timeline` holds only the entries needed up front; see AgentTaskChainItem.timeline_complete.
    timeline_complete: bool = True
    thinking_history: List[Dict[str, Any]] = []
    checkpoint_data: Optional[Dict[str, Any]] = None
    reasoning_fallback_model_used: Optional[str] = None
    model_used: Optional[str] = None
    model_id: Optional[str] = None
    # Names the stored state of the chain this response was built from, and is set only once every turn has finished and the chain has settled. GET /{agent_task_id}/chain-version returns the same value while the chain is unchanged.
    chain_version: Optional[str] = None

    @field_serializer('timestamp')
    def serialize_timestamp(self, timestamp: datetime) -> str:
        return serialize_datetime_with_z(timestamp)


class AgentTaskExecutionTimelineResponse(BaseModel):
    """The complete execution timeline of one turn, loaded when the person opens that turn's activity."""
    agent_task_id: str
    execution_timeline: List[Dict[str, Any]] = []


class AgentTaskChainVersionResponse(BaseModel):
    """Names the stored state of a chain so a client can tell whether a copy it kept is still current."""
    agent_task_id: str
    chain_version: str
    # True when every turn has finished and the newest write is old enough that the chain will not change under this version.
    settled: bool


class DeleteAgentTaskResponse(BaseModel):
    """Response for agent_task deletion."""
    success: bool
    message: str


class ArchiveAgentTaskResponse(BaseModel):
    """Response for archiving or un-archiving an agent task chain."""
    success: bool
    message: str


class ActiveAgentItem(BaseModel):
    """An active agent task that is currently processing."""
    id: str
    original_prompt: str
    timestamp: datetime
    status: str
    current_step: Optional[str] = None
    # The thread the task belongs to; a root task is its own root. The Home board uses it to leave out tasks whose thread is open in its own window.
    root_task_id: Optional[str] = None
    # Where the task came from (conversation, scheduled_task, todo, todo_workspace), or null for a task the person started directly. The Home board uses it to say which capability the work belongs to.
    origin_type: Optional[str] = None

    @field_serializer('timestamp')
    def serialize_timestamp(self, timestamp: datetime) -> str:
        return serialize_datetime_with_z(timestamp)


class ActiveAgentsResponse(BaseModel):
    """Response for active agents list."""
    agents: List[ActiveAgentItem]
    count: int
