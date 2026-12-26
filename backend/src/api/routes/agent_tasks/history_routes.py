"""History and detail routes for agent tasks."""

import asyncio
import logging
from datetime import datetime, timedelta
from typing import Annotated, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService  # type: ignore[import-untyped]
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.list_filters import (  # type: ignore[import-untyped]
    AgentTaskAttributeFilter,
    AgentTaskListFilters,
)
from api.dependencies import get_sqlite_knowledge_service  # type: ignore[import-untyped]
from api.services.agent_follow_ups.follow_up_events import notify_follow_ups_changed
from api.services.agent_follow_ups.follow_up_scheduler import run_agent_follow_up_scheduler_once
from api.services.agent_follow_ups.wait_events import active_waits
from api.services.agent_processing.lifecycle.runtime.connection_status_events import active_connection_states
from api.services.agent_processing.lifecycle.delegation.delegated_agent_evidence_service import (
    DelegatedAgentEvidenceService,
)

from .detail_builder import load_agent_task_detail
from .detail_cache import CachedAgentTaskDetail
from .models import (
    ActiveAgentItem,
    ActiveConnectionStateItem,
    ActiveConnectionStatesResponse,
    ActiveWaitItem,
    ActiveWaitsResponse,
    ActiveAgentsResponse,
    AgentTaskChainVersionResponse,
    AgentTaskDetailResponse,
    AgentTaskExecutionTimelineResponse,
    AgentTaskHistoryResponse,
    AgentTaskListItem,
    AgentTaskSearchMatchesResponse,
    CancelPendingFollowUpsResponse,
    CheckFollowUpNowResponse,
    PendingFollowUpItem,
    PendingFollowUpsResponse,
)
from .utils import (
    derive_result_severity,
    extract_result_data,
    extract_result_outcome,
    extract_verification_status,
)

logger = logging.getLogger(__name__)

router = APIRouter()

SOURCE_FILTER_PATTERN = "^(direct|conversation|todo|meeting|scheduled)$"
TURNS_FILTER_PATTERN = "^(single|follow_ups)$"


AttributeFilterOp = Literal["eq", "neq", "in", "gt", "gte", "lt", "lte", "contains", "missing", "exists"]


class AttributeFilterQuery(BaseModel):
    """One field filter in the `attribute_filters` query parameter. By default (op `in`) chains keep a value from `value`, and also chains with no value when `include_missing`. With no `value`, `include_missing` keeps only chains with no value. The other ops compare against the first entry of `value`: eq, neq, gt, gte, lt, lte, and contains."""

    key: str = Field(min_length=1)
    op: AttributeFilterOp = "in"
    value: List[str] = Field(default_factory=list, max_length=200)
    include_missing: bool = False


ATTRIBUTE_FILTERS_DESCRIPTION = (
    "JSON list of field filters, such as [{\"key\": \"region\", \"value\": [\"emea\"], \"include_missing\": true}] or [{\"key\": \"decisions\", \"op\": \"gte\", \"value\": [\"3\"]}]. "
    "Chains are kept when the graph entity behind them matches every filter."
)


def _parse_attribute_filters(raw: Optional[str]) -> List[AttributeFilterQuery]:
    """Read the JSON `attribute_filters` parameter; malformed input is a client error, not a server failure."""
    if not raw:
        return []
    try:
        return TypeAdapter(List[AttributeFilterQuery]).validate_json(raw)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=f"attribute_filters is not valid: {exc.errors(include_url=False, include_context=False, include_input=False)}") from exc


async def _list_filters(
    knowledge_service: SQLiteKnowledgeService,
    start_date: Optional[datetime],
    end_date: Optional[datetime],
    source: Optional[str],
    status: Optional[str],
    app: Optional[str],
    has_documents: Optional[bool],
    turns: Optional[str],
    attribute_filters: Optional[str] = None,
) -> AgentTaskListFilters:
    """Gather the sidebar filter query parameters shared by the history list and the history search."""
    parsed = _parse_attribute_filters(attribute_filters)
    value_types = await knowledge_service.entity_graph_repository.attribute_value_types([item.key for item in parsed]) if parsed else {}
    return AgentTaskListFilters(
        start_date=start_date,
        end_date=end_date,
        source=source,
        status=status,
        app_contains=app,
        has_documents=has_documents,
        multi_turn=None if turns is None else turns == "follow_ups",
        attribute_filters=tuple(
            AgentTaskAttributeFilter(
                key=item.key.strip().lower(),
                values=tuple(item.value),
                op=item.op,
                include_missing=item.include_missing,
                value_type=value_types.get(item.key.strip().lower()),
            )
            for item in parsed
            if item.value or item.include_missing or item.op == "exists"
        ),
    )


async def _checklist_counts(knowledge_service: SQLiteKnowledgeService, root_task_ids: list) -> dict:
    """Checklist counters for the sidebar badge. A failure here only hides the badge; it never fails the history list."""
    try:
        return await knowledge_service.agent_checklist_repository.counts_for_roots(root_task_ids)
    except Exception:
        logger.warning("Could not read checklist counts for the task history", exc_info=True)
        return {}


@router.get("/history", response_model=AgentTaskHistoryResponse, summary="Get AgentTask History")
async def get_agent_task_history(
    limit: int = Query(50, ge=1, le=300, description="Maximum number of agent tasks to return"),
    offset: int = Query(0, ge=0, description="Number of agent tasks to skip for pagination"),
    status: Optional[str] = Query(None, description="Filter by status (e.g., 'completed'), or 'active' for chains that are running or waiting"),
    archived: bool = Query(False, description="When true, return only archived chains; otherwise only chains that are not archived"),
    start_date: Annotated[Optional[datetime], Query(description="Only chains whose last activity is at or after this instant")] = None,
    end_date: Annotated[Optional[datetime], Query(description="Only chains whose last activity is at or before this instant")] = None,
    source: Annotated[Optional[str], Query(pattern=SOURCE_FILTER_PATTERN, description="Where the task came from: direct, conversation, todo, meeting or scheduled")] = None,
    app: Annotated[Optional[str], Query(description="Only chains captured in an application whose name contains this text")] = None,
    has_documents: Annotated[Optional[bool], Query(description="True keeps chains with documents and false keeps chains without")] = None,
    turns: Annotated[Optional[str], Query(pattern=TURNS_FILTER_PATTERN, description="single keeps one-turn chains and follow_ups keeps chains with follow-ups")] = None,
    attribute_filters: Annotated[Optional[str], Query(description=ATTRIBUTE_FILTERS_DESCRIPTION)] = None,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service)
) -> AgentTaskHistoryResponse:
    """
    Get paginated list of agent_task history.
    Returns summary information for each agent task suitable for display in a sidebar.
    Only returns root agent tasks (not follow-ups in a chain).
    """
    try:
        summaries = await knowledge_service.agent_task_service.list_recent_agent_task_summaries(
            limit=limit + 1,  # Fetch one extra to check if there are more
            offset=offset,
            archived=archived,
            filters=await _list_filters(knowledge_service, start_date, end_date, source, status, app, has_documents, turns, attribute_filters),
        )

        # Check if there are more results
        has_more = len(summaries) > limit
        if has_more:
            summaries = summaries[:limit]  # Trim to requested limit

        agent_task_ids = [summary["id"] for summary in summaries]
        scheduled_mapping = await knowledge_service.scheduled_agent_task_repository.get_scheduled_run_mapping(agent_task_ids)
        checklist_counts = await _checklist_counts(knowledge_service, agent_task_ids)

        # Convert to list items with preview
        agent_task_items = []
        for summary in summaries:
            agent_task_id = summary["id"]
            verification_status = extract_verification_status(summary.get("result_data"), task_id=agent_task_id)
            pending = verification_status == "pending"
            agent_task_items.append(AgentTaskListItem(
                id=agent_task_id,
                original_prompt=summary["original_prompt"],
                title=summary.get("title"),
                result_preview=summary.get("result_preview"),
                timestamp=summary["timestamp"],
                status="completed" if pending and summary["status"] == "failed" else summary["status"],
                outcome=None if pending else extract_result_outcome(summary.get("result_data")),
                result_severity=derive_result_severity(summary["status"], summary.get("result_data"), task_id=agent_task_id),
                verification_status=verification_status,
                file_count=summary.get("file_count", 0),
                app_name=summary.get("app_name"),
                follow_up_count=summary.get("follow_up_count", 0),
                origin_type=summary.get("origin_type"),
                origin_id=summary.get("origin_id"),
                archived_at=summary.get("archived_at"),
                is_scheduled_run=agent_task_id in scheduled_mapping,
                scheduled_agent_task_id=scheduled_mapping.get(agent_task_id, {}).get("scheduled_agent_task_id"),
                scheduled_agent_task_title=scheduled_mapping.get(agent_task_id, {}).get("scheduled_agent_task_title"),
                checklist_done=checklist_counts.get(agent_task_id, {}).get("done", 0),
                checklist_total=checklist_counts.get(agent_task_id, {}).get("total", 0),
                checklist_waiting_user=checklist_counts.get(agent_task_id, {}).get("waiting_user", 0),
            ))

        logger.info(f"Retrieved {len(agent_task_items)} agent_tasks for history (limit={limit}, offset={offset})")

        response = AgentTaskHistoryResponse(
            agentTasks=agent_task_items,
            total_count=len(agent_task_items),
            has_more=has_more
        )
        return response

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error getting agent_task history: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error retrieving agent_task history: {str(e)}")


@router.get("/agent-task-history/search", response_model=AgentTaskHistoryResponse, summary="Search AgentTask History")
async def search_agent_task_history(
    query: Optional[str] = Query(None, description="Text to search in agent task text"),
    status: Optional[str] = Query(None, description="Filter by status (e.g., 'completed', 'failed'), or 'active' for chains that are running or waiting"),
    app: Optional[str] = Query(None, description="Only chains captured in an application whose name contains this text"),
    days: Optional[int] = Query(None, ge=1, le=365, description="Only search within the last N days"),
    limit: int = Query(50, ge=1, le=300, description="Maximum number of results to return"),
    offset: int = Query(0, ge=0, description="Number of results to skip for pagination"),
    archived: bool = Query(False, description="When true, search only archived chains; otherwise only chains that are not archived"),
    start_date: Annotated[Optional[datetime], Query(description="Only chains whose last activity is at or after this instant")] = None,
    end_date: Annotated[Optional[datetime], Query(description="Only chains whose last activity is at or before this instant")] = None,
    source: Annotated[Optional[str], Query(pattern=SOURCE_FILTER_PATTERN, description="Where the task came from: direct, conversation, todo, meeting or scheduled")] = None,
    has_documents: Annotated[Optional[bool], Query(description="True keeps chains with documents and false keeps chains without")] = None,
    turns: Annotated[Optional[str], Query(pattern=TURNS_FILTER_PATTERN, description="single keeps one-turn chains and follow_ups keeps chains with follow-ups")] = None,
    attribute_filters: Annotated[Optional[str], Query(description=ATTRIBUTE_FILTERS_DESCRIPTION)] = None,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service)
) -> AgentTaskHistoryResponse:
    """
    Search agent_task history with text search and filtering.

    Searches both original_prompt and transcribed_prompt fields.
    Returns summary information for each matching agent task suitable for display in a sidebar.
    Only returns root agent tasks (not follow-ups in a chain).
    """
    try:
        # Calculate start_date if days filter is specified
        days_start_date = None
        if days:
            days_start_date = datetime.now() - timedelta(days=days)

        summaries = await knowledge_service.agent_task_service.search_agent_task_summaries(
            query=query,
            start_date=days_start_date,
            limit=limit + 1,  # Fetch one extra to check if there are more
            offset=offset,
            archived=archived,
            filters=await _list_filters(knowledge_service, start_date, end_date, source, status, app, has_documents, turns, attribute_filters),
        )

        # Check if there are more results
        has_more = len(summaries) > limit
        if has_more:
            summaries = summaries[:limit]  # Trim to requested limit

        agent_task_ids = [summary["id"] for summary in summaries]
        scheduled_mapping = await knowledge_service.scheduled_agent_task_repository.get_scheduled_run_mapping(agent_task_ids)
        checklist_counts = await _checklist_counts(knowledge_service, agent_task_ids)

        # Convert to list items with preview
        agent_task_items = []
        for summary in summaries:
            agent_task_id = summary["id"]
            verification_status = extract_verification_status(summary.get("result_data"), task_id=agent_task_id)
            pending = verification_status == "pending"
            agent_task_items.append(AgentTaskListItem(
                id=agent_task_id,
                original_prompt=summary["original_prompt"],
                title=summary.get("title"),
                result_preview=summary.get("result_preview"),
                timestamp=summary["timestamp"],
                status="completed" if pending and summary["status"] == "failed" else summary["status"],
                outcome=None if pending else extract_result_outcome(summary.get("result_data")),
                result_severity=derive_result_severity(summary["status"], summary.get("result_data"), task_id=agent_task_id),
                verification_status=verification_status,
                file_count=summary.get("file_count", 0),
                app_name=summary.get("app_name"),
                follow_up_count=summary.get("follow_up_count", 0),
                origin_type=summary.get("origin_type"),
                origin_id=summary.get("origin_id"),
                archived_at=summary.get("archived_at"),
                is_scheduled_run=agent_task_id in scheduled_mapping,
                scheduled_agent_task_id=scheduled_mapping.get(agent_task_id, {}).get("scheduled_agent_task_id"),
                scheduled_agent_task_title=scheduled_mapping.get(agent_task_id, {}).get("scheduled_agent_task_title"),
                checklist_done=checklist_counts.get(agent_task_id, {}).get("done", 0),
                checklist_total=checklist_counts.get(agent_task_id, {}).get("total", 0),
                checklist_waiting_user=checklist_counts.get(agent_task_id, {}).get("waiting_user", 0),
            ))

        logger.info(f"AgentTask search returned {len(agent_task_items)} results (query={query}, status={status}, app={app})")

        return AgentTaskHistoryResponse(
            agentTasks=agent_task_items,
            total_count=len(agent_task_items),
            has_more=has_more
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error searching agent_task history: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error searching agent_task history: {str(e)}")


@router.get("/active", response_model=ActiveAgentsResponse, summary="Get Active Agent Tasks")
async def get_active_agent_tasks(
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service)
) -> ActiveAgentsResponse:
    """
    Get all currently active/processing agent_tasks.

    Active agent tasks are those with status in ('routing', 'processing', 'awaiting_user_input').
    Used to restore multi-agent state on app launch and to populate the active agents sidebar.
    """
    try:
        # Get active agent tasks from the service
        active_agent_tasks = await knowledge_service.agent_task_service.list_active_agent_tasks()

        # Convert to response items
        agent_items = []
        for agent_task in active_agent_tasks:
            agent_items.append(ActiveAgentItem(
                id=agent_task.id,
                original_prompt=agent_task.original_prompt or agent_task.transcribed_prompt or "",
                timestamp=agent_task.timestamp,
                status=agent_task.status or "processing",
                current_step=agent_task.current_step,
                root_task_id=getattr(agent_task, "root_task_id", None) or agent_task.id,
                origin_type=getattr(agent_task, "origin_type", None),
            ))

        logger.info(f"Retrieved {len(agent_items)} active agents")

        return ActiveAgentsResponse(
            agents=agent_items,
            count=len(agent_items)
        )

    except Exception as e:
        logger.error(f"Error getting active agent tasks: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error retrieving active agent tasks: {str(e)}")


async def _delegated_provider_report_cards(
    knowledge_service: SQLiteKnowledgeService,
    parent_agent_task_id: str,
) -> list[dict[str, object]]:
    runs = getattr(knowledge_service, "delegated_agent_repository", None)
    evidence = getattr(knowledge_service, "delegated_agent_evidence_repository", None)
    if runs is None or evidence is None:
        return []
    try:
        return await DelegatedAgentEvidenceService(
            delegated_agent_repository=runs,
            evidence_repository=evidence,
        ).build_parent_report_cards(parent_agent_task_id=parent_agent_task_id)
    except Exception as exc:  # noqa: BLE001 - optional presentation data must not hide a task detail.
        logger.debug(
            "Delegated provider report-card detail projection failed for %s: %s",
            parent_agent_task_id,
            exc.__class__.__name__,
        )
        return []


@router.get("/follow-ups/pending", response_model=PendingFollowUpsResponse, summary="Get Pending Follow-Up Checks")
async def get_pending_follow_ups(
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service)
) -> PendingFollowUpsResponse:
    """List the Agent Task chains that are waiting on a scheduled follow-up check and when each is due."""
    try:
        due_by_root = await knowledge_service.agent_task_follow_up_repository.all_pending_due_by_root()
        return PendingFollowUpsResponse(
            follow_ups=[
                PendingFollowUpItem(root_task_id=root_task_id, due_at=due_at)
                for root_task_id, due_at in sorted(due_by_root.items(), key=lambda item: item[1])
            ]
        )
    except Exception as e:
        logger.error(f"Error getting pending follow-ups: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error retrieving pending follow-ups: {str(e)}")


@router.get("/waits/active", response_model=ActiveWaitsResponse, summary="Get In-Run Waits")
async def get_active_waits() -> ActiveWaitsResponse:
    """List the running Agent Tasks that are waiting inside their turn before they check again, and when each resumes."""
    return ActiveWaitsResponse(
        waits=[
            ActiveWaitItem(agent_task_id=wait.agent_task_id, resume_at_epoch_ms=wait.resume_at_epoch_ms, reason=wait.reason)
            for wait in active_waits()
        ]
    )


@router.get(
    "/connection-states/active",
    response_model=ActiveConnectionStatesResponse,
    summary="Get Active Connection States",
)
async def get_active_connection_states() -> ActiveConnectionStatesResponse:
    """List running Agent Tasks that are waiting on a silent model or reconnecting, so freshly opened windows show accurate countdowns."""
    return ActiveConnectionStatesResponse(
        states=[ActiveConnectionStateItem(**state.to_payload()) for state in active_connection_states()]
    )


@router.delete(
    "/follow-ups/{root_task_id}",
    response_model=CancelPendingFollowUpsResponse,
    summary="Stop Scheduled Follow-Up Checks",
)
async def cancel_pending_follow_ups(
    root_task_id: str,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service)
) -> CancelPendingFollowUpsResponse:
    """Cancel every still-scheduled follow-up check for one chain; a check already being dispatched is left to finish."""
    try:
        canceled = await knowledge_service.agent_task_follow_up_repository.cancel_pending_for_root(
            root_task_id, reason="Stopped by the user"
        )
        if canceled:
            await notify_follow_ups_changed([root_task_id])
        return CancelPendingFollowUpsResponse(success=True, canceled_count=int(canceled or 0))
    except Exception as e:
        logger.error(f"Error canceling pending follow-ups for {root_task_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error stopping scheduled follow-ups: {str(e)}")


# Passes started by "check now", held so the event loop does not drop them before they finish.
_check_now_passes: set = set()


async def _run_scheduler_pass() -> None:
    try:
        await run_agent_follow_up_scheduler_once()
    except Exception:
        logger.exception("The scheduler pass started by Check now failed")


@router.post(
    "/follow-ups/{root_task_id}/check-now",
    response_model=CheckFollowUpNowResponse,
    summary="Run the Next Scheduled Follow-Up Check Now",
)
async def check_follow_up_now(
    root_task_id: str,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service)
) -> CheckFollowUpNowResponse:
    """Make the soonest still-scheduled follow-up check of one chain due now and have the scheduler look straight away.

    Only that one check moves; later checks keep their times. A chain that is still busy defers the check by a minute, as any due check does.
    """
    try:
        brought_forward = await knowledge_service.agent_task_follow_up_repository.bring_soonest_due_now(root_task_id)
        if brought_forward:
            await notify_follow_ups_changed([root_task_id])
            # Not awaited: the pass submits the check as a new turn, which may take a while, and the person only needs to know it was asked for.
            pass_task = asyncio.create_task(_run_scheduler_pass())
            _check_now_passes.add(pass_task)
            pass_task.add_done_callback(_check_now_passes.discard)
        return CheckFollowUpNowResponse(success=True, brought_forward=int(brought_forward or 0))
    except Exception as e:
        logger.error(f"Error bringing forward the follow-up check for {root_task_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error starting the scheduled follow-up check: {str(e)}")


@router.get(
    "/{root_task_id}/search-matches",
    response_model=AgentTaskSearchMatchesResponse,
    summary="Find the turns of an AgentTask chain that match a search",
)
async def get_agent_task_search_matches(
    root_task_id: str,
    query: str = Query("", description="The text typed in the task search box"),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> AgentTaskSearchMatchesResponse:
    """Say which turns of a chain contain the search words, so the result window can open the right turn."""
    try:
        matches = await knowledge_service.agent_task_service.find_search_matching_turns(root_task_id, query)
    except Exception as e:
        logger.error(f"Error finding search matches for agent_task {root_task_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error finding search matches: {str(e)}")
    if matches is None:
        raise HTTPException(status_code=404, detail="AgentTask not found")
    return AgentTaskSearchMatchesResponse(tokens=matches.tokens, matched_turn_ids=matches.matched_turn_ids)


TimelineMode = Annotated[
    str,
    Query(pattern="^(full|lean)$", description="'lean' leaves out the step-by-step activity of older finished turns; load it per turn from /execution-timeline"),
]


async def _load_detail(
    agent_task_id: str,
    knowledge_service: SQLiteKnowledgeService,
    timeline: str,
) -> CachedAgentTaskDetail:
    return await load_agent_task_detail(
        knowledge_service,
        agent_task_id,
        lean=timeline == "lean",
        load_report_cards=lambda task_id: _delegated_provider_report_cards(knowledge_service, task_id),
    )


async def get_agent_task_details(
    agent_task_id: str,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
    timeline: str = "full",
) -> AgentTaskDetailResponse:
    """The detail of an agent task and its follow-up chain, as a model. The HTTP route below serves the same data as pre-encoded JSON."""
    try:
        return (await _load_detail(agent_task_id, knowledge_service, timeline)).detail
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error getting agent_task details: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error retrieving agent_task: {str(e)}")


@router.get("/{agent_task_id}", response_model=AgentTaskDetailResponse, summary="Get AgentTask Details")
async def get_agent_task_details_route(
    agent_task_id: str,
    timeline: TimelineMode = "full",
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Response:
    """
    Get full details for a specific agent_task by ID.
    Used when selecting an agent task from the history sidebar to view its full content.
    Includes any follow-up agent tasks in the chain.

    The response is encoded off the event loop, because a long chain is far too large to encode on it. With `timeline=lean`, finished turns other than the newest few carry only their decisions, commands, final summary and artifacts, and say so in `timeline_complete`.
    """
    try:
        cached = await _load_detail(agent_task_id, knowledge_service, timeline)
        return Response(content=await cached.json_bytes(), media_type="application/json")
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error getting agent_task details: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error retrieving agent_task: {str(e)}")


@router.get(
    "/{agent_task_id}/execution-timeline",
    response_model=AgentTaskExecutionTimelineResponse,
    summary="Get the complete execution timeline of one turn",
)
async def get_agent_task_execution_timeline(
    agent_task_id: str,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> AgentTaskExecutionTimelineResponse:
    """Serve one turn's whole step-by-step activity, which the lean detail leaves out for older finished turns."""
    try:
        record = await knowledge_service.agent_task_service.get_agent_task(agent_task_id)
        if not record:
            raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
        timeline = (await asyncio.to_thread(extract_result_data, record))[4]
        return AgentTaskExecutionTimelineResponse(
            agent_task_id=record.id,
            execution_timeline=timeline if isinstance(timeline, list) else [],
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error getting execution timeline for agent_task {agent_task_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error retrieving execution timeline: {str(e)}")


@router.get(
    "/{agent_task_id}/chain-version",
    response_model=AgentTaskChainVersionResponse,
    summary="Get a version that changes whenever the chain is written to",
)
async def get_agent_task_chain_version(
    agent_task_id: str,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> AgentTaskChainVersionResponse:
    """Let a client check, without loading the chain, whether a copy it kept is still current."""
    try:
        fingerprint = await knowledge_service.agent_task_service.get_agent_task_chain_fingerprint(agent_task_id)
    except Exception as e:
        logger.error(f"Error reading chain version for agent_task {agent_task_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error reading chain version: {str(e)}")
    if fingerprint is None:
        raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
    return AgentTaskChainVersionResponse(
        agent_task_id=agent_task_id,
        chain_version=fingerprint.version,
        settled=fingerprint.is_settled,
    )
