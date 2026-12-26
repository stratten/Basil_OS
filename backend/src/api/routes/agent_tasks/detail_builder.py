"""Builds the detail response for an agent task and its follow-up chain.

The shaping of a long chain is a lot of CPU work, so it runs in a worker thread and leaves the event loop free for the rest of the backend. A finished chain's result is kept in `DETAIL_CACHE` for as long as the chain's stored fingerprint stays the same.
"""

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence

from fastapi import HTTPException

from api.services.agent_processing.lifecycle.finalization.task_state_persistence import (
    normalize_thinking_history,
)

from .detail_cache import DETAIL_CACHE, TURN_CACHE, AgentTaskDetailCache, AgentTurnShapeCache, CachedAgentTaskDetail
from .models import (
    AgentTaskChainItem,
    AgentTaskDetailResponse,
    AgentTaskPresentationSummaryResponse,
)
from .projections.artifact_presentation import build_agent_task_presentation_summary
from .projections.lean_timeline import FULL_TIMELINE_TURN_COUNT, lean_execution_timeline
from .utils import (
    derive_result_severity,
    extract_checkpoint_data,
    extract_connection_references,
    extract_model_used,
    extract_original_model_id,
    extract_result_data,
    extract_result_outcome,
    extract_suggested_follow_ups,
    extract_verification_status,
)

logger = logging.getLogger(__name__)

ReportCardLoader = Callable[[str], Awaitable[List[Dict[str, object]]]]

_TERMINAL_STATUSES = frozenset({"completed", "failed", "canceled"})
_REPORT_CARD_CONCURRENCY = 8


@dataclass
class _Turn:
    result_message: Optional[str]
    files: Any
    reference_paths: Any
    error_message: Optional[str]
    timeline: Any
    timeline_complete: bool
    thinking_history: Any
    presentation_summary: Dict[str, Any]


def _prepare_turn(record: Any, report_cards: List[Dict[str, object]], lean: bool) -> _Turn:
    """Extract one turn's display fields. The presentation summary is built from the whole timeline, then the timeline is trimmed when `lean` allows it."""
    result_message, files, reference_paths, error_message, timeline = extract_result_data(record)
    result_data = record.result_data if isinstance(record.result_data, dict) else None
    thinking_history = normalize_thinking_history(
        result_data.get("thinking_history") if result_data is not None else None
    )
    presentation_summary = build_agent_task_presentation_summary(
        agent_task_id=record.id,
        lifecycle=record.status,
        result_data=result_data,
        execution_timeline=timeline if isinstance(timeline, list) else None,
        files=files,
        delegated_provider_report_cards=report_cards,
    )
    timeline_complete = True
    # A run that is still working keeps its whole timeline, because the window is showing it live.
    if lean and isinstance(timeline, list) and record.status in _TERMINAL_STATUSES:
        trimmed = lean_execution_timeline(timeline)
        if trimmed is not None and len(trimmed) < len(timeline):
            timeline, timeline_complete = trimmed, False
    return _Turn(
        result_message=result_message,
        files=files,
        reference_paths=reference_paths,
        error_message=error_message,
        timeline=timeline,
        timeline_complete=timeline_complete,
        thinking_history=thinking_history,
        presentation_summary=presentation_summary,
    )


def _chain_item(record: Any, turn: _Turn) -> AgentTaskChainItem:
    result_data = record.result_data
    verification_status = extract_verification_status(result_data, task_id=record.id)
    pending = verification_status == "pending"
    return AgentTaskChainItem(
        id=record.id,
        original_prompt=record.original_prompt,
        display_prompt_markdown=record.display_prompt_markdown,
        timestamp=record.timestamp,
        status="completed" if pending and record.status == "failed" else record.status,
        outcome=None if pending else extract_result_outcome(result_data),
        suggested_follow_ups=[] if pending else extract_suggested_follow_ups(result_data),
        result_severity=derive_result_severity(record.status, result_data, task_id=record.id),
        verification_status=verification_status,
        result_message=turn.result_message,
        files=turn.files,
        agent_task_presentation_summary=AgentTaskPresentationSummaryResponse(**turn.presentation_summary),
        reference_paths=turn.reference_paths,
        connection_references=extract_connection_references(record),
        root_task_id=record.root_task_id,
        previous_task_id=record.previous_task_id,
        chain_sequence_number=record.chain_sequence_number or 0,
        error_message=None if pending else turn.error_message,
        execution_timeline=turn.timeline,
        timeline_complete=turn.timeline_complete,
        thinking_history=turn.thinking_history,
        reasoning_fallback_model_used=(
            result_data.get("reasoning_fallback_model_used") if isinstance(result_data, dict) else None
        ),
        model_used=extract_model_used(result_data),
        model_id=extract_original_model_id(record),
        origin_type=record.origin_type,
        origin_id=record.origin_id,
    )


def _shape_detail(
    root_record: Any,
    chain: Sequence[Any],
    report_cards_by_id: Dict[str, List[Dict[str, object]]],
    lean: bool,
    chain_version: Optional[str],
) -> AgentTaskDetailResponse:
    """Turn the stored records into the response. Pure CPU work, so the caller runs it off the event loop."""
    ordered_chain = sorted(chain, key=lambda record: getattr(record, "chain_sequence_number", None) or 0)
    # The root counts as a turn even when the chain read did not return it, so a task with no follow-ups is never trimmed.
    members = ordered_chain if any(record.id == root_record.id for record in ordered_chain) else [root_record, *ordered_chain]
    full_timeline_ids = {record.id for record in members[-FULL_TIMELINE_TURN_COUNT:]}

    root_turn = _prepare_turn(
        root_record,
        report_cards_by_id.get(root_record.id, []),
        lean and root_record.id not in full_timeline_ids,
    )
    follow_ups: List[AgentTaskChainItem] = []
    for chain_record in ordered_chain:
        if chain_record.id == root_record.id:
            continue
        turn = _prepare_turn(
            chain_record,
            report_cards_by_id.get(chain_record.id, []),
            lean and chain_record.id not in full_timeline_ids,
        )
        follow_ups.append(_chain_item(chain_record, turn))
    follow_ups.sort(key=lambda item: item.chain_sequence_number)
    return AgentTaskDetailResponse(**_root_fields(root_record, root_turn), follow_ups=follow_ups, chain_version=chain_version)


def _root_fields(root_record: Any, root_turn: _Turn) -> Dict[str, Any]:
    """Everything in the detail response that comes from the root turn, which is all of it except the follow-ups and the chain version. A finished root keeps this whole, so it is what the turn cache holds for the root."""
    result_data = root_record.result_data
    verification_status = extract_verification_status(result_data, task_id=root_record.id)
    pending = verification_status == "pending"
    return dict(
        id=root_record.id,
        original_prompt=root_record.original_prompt,
        transcribed_prompt=root_record.transcribed_prompt,
        display_prompt_markdown=root_record.display_prompt_markdown,
        title=root_record.title,
        origin_type=root_record.origin_type,
        origin_id=root_record.origin_id,
        timestamp=root_record.timestamp,
        status="completed" if pending and root_record.status == "failed" else root_record.status,
        outcome=None if pending else extract_result_outcome(result_data),
        suggested_follow_ups=[] if pending else extract_suggested_follow_ups(result_data),
        result_severity=derive_result_severity(root_record.status, result_data, task_id=root_record.id),
        verification_status=verification_status,
        result_message=root_turn.result_message,
        app_name=root_record.app_name,
        window_title=root_record.window_title,
        files=root_turn.files,
        agent_task_presentation_summary=AgentTaskPresentationSummaryResponse(**root_turn.presentation_summary),
        reference_paths=root_turn.reference_paths,
        connection_references=extract_connection_references(root_record),
        root_task_id=root_record.root_task_id,
        previous_task_id=root_record.previous_task_id,
        error_message=None if pending else root_turn.error_message,
        execution_timeline=root_turn.timeline,
        timeline_complete=root_turn.timeline_complete,
        thinking_history=root_turn.thinking_history,
        checkpoint_data=extract_checkpoint_data(root_record),
        reasoning_fallback_model_used=(
            result_data.get("reasoning_fallback_model_used") if isinstance(result_data, dict) else None
        ),
        model_used=extract_model_used(result_data),
        model_id=extract_original_model_id(root_record),
    )


async def _report_cards_by_id(
    task_ids: Sequence[str],
    load_report_cards: ReportCardLoader,
) -> Dict[str, List[Dict[str, object]]]:
    """Look up every turn's delegated provider report cards at once instead of one turn after another."""
    semaphore = asyncio.Semaphore(_REPORT_CARD_CONCURRENCY)

    async def load_one(task_id: str) -> tuple:
        async with semaphore:
            return task_id, await load_report_cards(task_id)

    return dict(await asyncio.gather(*(load_one(task_id) for task_id in task_ids)))


def _shape_turns(
    root_record: Optional[Any],
    records: Sequence[Any],
    report_cards_by_id: Dict[str, List[Dict[str, object]]],
    lean: bool,
    full_timeline_ids: frozenset,
    root_id: str,
) -> tuple:
    """Shape only the turns that were read: the root's fields when the root was read, and one chain item for each follow-up. Pure CPU work, so the caller runs it off the event loop."""
    root_fields: Optional[Dict[str, Any]] = None
    if root_record is not None:
        root_turn = _prepare_turn(root_record, report_cards_by_id.get(root_record.id, []), lean and root_record.id not in full_timeline_ids)
        root_fields = _root_fields(root_record, root_turn)
    items: Dict[str, AgentTaskChainItem] = {}
    for record in records:
        if record.id == root_id:
            continue
        turn = _prepare_turn(record, report_cards_by_id.get(record.id, []), lean and record.id not in full_timeline_ids)
        items[record.id] = _chain_item(record, turn)
    return root_fields, items


def _assemble_detail(root_fields: Dict[str, Any], items: List[AgentTaskChainItem], chain_version: Optional[str]) -> AgentTaskDetailResponse:
    items.sort(key=lambda item: item.chain_sequence_number)
    return AgentTaskDetailResponse(**root_fields, follow_ups=items, chain_version=chain_version)


def _turn_key(turn_id: str, is_root: bool, lean: bool, full_timeline_ids: frozenset) -> tuple:
    """Where one turn's shaped result is kept. The root's fields and a follow-up's chain item are different shapes of the same row, and the same row is the root of its own chain when it is opened by itself and a follow-up in the chain above it, so the role is part of the key and one can never be handed back as the other."""
    return ("root" if is_root else "item", turn_id, lean and turn_id not in full_timeline_ids)


async def _build_detail_reusing_turns(
    agent_task_service: Any,
    agent_task_id: str,
    lean: bool,
    load_report_cards: ReportCardLoader,
    chain_version: Optional[str],
    fingerprint: Any,
    turn_cache: AgentTurnShapeCache,
) -> AgentTaskDetailResponse:
    """Build the detail from the turns kept in `turn_cache`, reading and shaping only the turns that are new, changed, or still working.

    A chain that is still working never has a settled whole-chain version, so without this every request rebuilt every turn of it, which on a chain of hundreds of turns is hundreds of megabytes of JSON read and parsed again and again. A finished turn is kept for the version of its row, so what the person is waiting on is the turn that is actually changing.
    """
    order = fingerprint.turn_order
    # The same window the whole-chain shaping uses: the newest turns keep their whole timeline.
    full_timeline_ids = frozenset(order[-FULL_TIMELINE_TURN_COUNT:])
    kept: Dict[str, Any] = {}
    missing: List[str] = []
    for turn_id in order:
        key = _turn_key(turn_id, turn_id == agent_task_id, lean, full_timeline_ids)
        hit = turn_cache.get(key, fingerprint.turn_versions[turn_id]) if turn_id in fingerprint.settled_turn_ids else None
        if hit is None:
            missing.append(turn_id)
        else:
            kept[turn_id] = hit

    follow_up_ids = [turn_id for turn_id in missing if turn_id != agent_task_id]
    root_record = None
    if agent_task_id in missing:
        root_record = await agent_task_service.get_agent_task(agent_task_id)
        if not root_record:
            raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
    records: List[Any] = []
    if follow_up_ids:
        records = await agent_task_service.get_agent_task_chain_for_detail(agent_task_id, only_ids=follow_up_ids)
    read_ids = list(dict.fromkeys([*([agent_task_id] if root_record is not None else []), *(record.id for record in records)]))
    report_cards_by_id = await _report_cards_by_id(read_ids, load_report_cards) if read_ids else {}
    root_fields, shaped = await asyncio.to_thread(
        _shape_turns, root_record, records, report_cards_by_id, lean, full_timeline_ids, agent_task_id
    )

    # Kept only now that every read and every shaping step has succeeded, so a failed build leaves nothing half-stored.
    settled = fingerprint.settled_turn_ids
    if root_fields is not None and agent_task_id in settled:
        turn_cache.put(_turn_key(agent_task_id, True, lean, full_timeline_ids), fingerprint.turn_versions[agent_task_id], root_fields)
    for turn_id, item in shaped.items():
        if turn_id in settled:
            turn_cache.put(_turn_key(turn_id, False, lean, full_timeline_ids), fingerprint.turn_versions[turn_id], item)

    if root_fields is None:
        root_fields = kept[agent_task_id]
    items = [item for turn_id in order if turn_id != agent_task_id and (item := shaped.get(turn_id) or kept.get(turn_id)) is not None]
    detail = await asyncio.to_thread(_assemble_detail, root_fields, items, chain_version)
    logger.info(
        "Retrieved agent_task details for %s with %d follow-ups (lean=%s, %d of %d turns reused)",
        agent_task_id,
        len(detail.follow_ups),
        lean,
        len(kept),
        len(order),
    )
    return detail


async def _build_detail(
    agent_task_service: Any,
    agent_task_id: str,
    lean: bool,
    load_report_cards: ReportCardLoader,
    chain_version: Optional[str],
    fingerprint: Any = None,
    turn_cache: AgentTurnShapeCache = TURN_CACHE,
) -> AgentTaskDetailResponse:
    can_reuse_turns = (
        fingerprint is not None
        and bool(getattr(fingerprint, "turn_order", ()))
        and agent_task_id in getattr(fingerprint, "turn_versions", {})
        and getattr(agent_task_service, "get_agent_task_chain_for_detail", None) is not None
    )
    if can_reuse_turns:
        return await _build_detail_reusing_turns(
            agent_task_service, agent_task_id, lean, load_report_cards, chain_version, fingerprint, turn_cache
        )
    root_record = await agent_task_service.get_agent_task(agent_task_id)
    if not root_record:
        raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
    # The task page needs only a few keys of each turn's accumulated artifacts, and reading the rest is what makes a long chain slow to open. A service without the slim read (a test double, say) falls back to the full chain.
    read_chain = getattr(agent_task_service, "get_agent_task_chain_for_detail", None) or agent_task_service.get_agent_task_chain
    chain = await read_chain(agent_task_id)
    task_ids = list(dict.fromkeys([root_record.id, *(record.id for record in chain)]))
    report_cards_by_id = await _report_cards_by_id(task_ids, load_report_cards)
    detail = await asyncio.to_thread(_shape_detail, root_record, chain, report_cards_by_id, lean, chain_version)
    logger.info(
        "Retrieved agent_task details for %s with %d follow-ups (lean=%s)",
        agent_task_id,
        len(detail.follow_ups),
        lean,
    )
    return detail


async def load_agent_task_detail(
    knowledge_service: Any,
    agent_task_id: str,
    *,
    lean: bool,
    load_report_cards: ReportCardLoader,
    cache: AgentTaskDetailCache = DETAIL_CACHE,
    turn_cache: AgentTurnShapeCache = TURN_CACHE,
) -> CachedAgentTaskDetail:
    """The detail of a task and its chain, from the cache when a finished chain has not changed since it was built, and otherwise built from the finished turns already kept."""
    agent_task_service = knowledge_service.agent_task_service
    # A service without a fingerprint (a test double, say) is simply never cached.
    read_fingerprint = getattr(agent_task_service, "get_agent_task_chain_fingerprint", None)
    fingerprint = await read_fingerprint(agent_task_id) if read_fingerprint is not None else None
    # The fingerprint is read before the records, so a write that lands in between leaves the version older than the data, which only costs one extra rebuild. A chain that has not settled gets no version, so no client keeps a copy of it.
    version = fingerprint.version if fingerprint is not None and fingerprint.is_settled else None

    async def build() -> AgentTaskDetailResponse:
        return await _build_detail(agent_task_service, agent_task_id, lean, load_report_cards, version, fingerprint, turn_cache)

    if fingerprint is not None and fingerprint.is_settled:
        return await cache.get_or_build((agent_task_id, lean), fingerprint.version, build)
    return CachedAgentTaskDetail(await build())
