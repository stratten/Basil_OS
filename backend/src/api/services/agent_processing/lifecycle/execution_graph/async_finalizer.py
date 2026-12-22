"""Off-critical-path outcome verification for agent tasks (P2).

The user-facing answer already streams during synthesis, and the deterministic part
of the finalizer (file merge, mechanical outcome, summary composition) is cheap. The
expensive part is the LLM outcome evaluation inside ``finalize_agent_task_result``.
This module builds a *provisional* envelope synchronously (no LLM eval) so the
completed result can broadcast immediately, then runs the LLM evaluation for every
model in a detached task that patches the persisted record and broadcasts
``agent_task_outcome_update`` so the UI resolves the outcome badge in place.

The detached task always resolves: a verifier error, timeout, empty verdict, or a
newer run canceling it still persists and broadcasts the provisional outcome as
``resolved`` so the UI never waits on a verification that will not arrive.
"""

from __future__ import annotations

import asyncio
import copy
import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, List, Optional, Set

from ..finalization.evaluation import (
    EVALUATOR_TIMEOUT_SECONDS,
    LOCAL_EVALUATOR_TIMEOUT_SECONDS,
    VERIFIER_THINKING_ITERATION,
)
from ..finalization.gap_continuation import apply_continuation_note, schedule_gap_continuation
from ..finalization.pending_work_follow_up import (
    apply_waiting_state,
    schedule_follow_up_for_pending_work,
)
from ..finalization.result_finalizer_tool import finalize_agent_task_result

logger = logging.getLogger(__name__)

# Hold references to detached verification tasks so they are not garbage-collected
# before completion (asyncio only keeps weak references to bare create_task tasks).
_PENDING_VERIFICATIONS: Set[asyncio.Task] = set()
_LOCAL_VERIFICATIONS: Set[asyncio.Task] = set()
# Reference-counted task IDs (both the turn ID and its root chain ID) whose off-path verification task is actively running in this process. Persisted rows that still say "pending" in SQLite without an entry here are orphaned from a prior process and must not be shown as in progress.
_PENDING_VERIFICATION_IDS: Dict[str, int] = {}


def is_verification_in_flight(task_id: Optional[str]) -> bool:
    """Return True only while an off-path outcome verification task is actively running for task_id in this process."""
    return bool(task_id and _PENDING_VERIFICATION_IDS.get(task_id, 0) > 0)

# The evaluator owns its own deadline; this outer bound only covers the rest of the finalizer so a hung step cannot leave the UI waiting.
_VERIFICATION_OUTER_TIMEOUT_SECONDS = EVALUATOR_TIMEOUT_SECONDS + 30


@dataclass
class FinalizeInputs:
    """All inputs shared by the provisional and refined finalizer calls."""

    original_prompt: str
    agent_task_id: Optional[str]
    active_app: Optional[str]
    steps: List[Dict[str, Any]]
    self_assessment: Optional[str] = None
    standardized_messages: List[str] = field(default_factory=list)
    metrics: Optional[Dict[str, Any]] = None
    tool_error_history: Optional[List[Dict[str, str]]] = None
    read_file_artifacts: Optional[List[Dict[str, Any]]] = None
    evaluation_context: Optional[str] = None
    synthesis_evidence: Optional[Dict[str, Any]] = None
    context_window_exceeded: Optional[Dict[str, Any]] = None
    model_declined: Optional[Dict[str, Any]] = None
    agent_final_answer: Optional[str] = None
    is_local_model: bool = False
    # The run came from a surface where the user asked to approve before Basil starts agents, and has not approved. Such a run may only offer an agent, so nothing that would start more agent work may be scheduled from its verdict.
    delegation_gated: bool = False


def cancel_pending_verifications() -> int:
    """Cancel in-flight local-model verifications (a newer local run would otherwise queue behind them on the single local model). Each canceled task still resolves its own outcome."""
    canceled = 0
    for task in list(_LOCAL_VERIFICATIONS):
        if not task.done():
            task.cancel()
            canceled += 1
    return canceled


def mark_verification_status(envelope: Optional[Dict[str, Any]], status: str) -> None:
    """Tag the envelope's result_payload so the UI can show pending vs resolved.

    Resolving a provisional envelope makes its mechanical verdict final, so the "Partial result: ..." sentence that the provisional pass held back is put back at the start of the text now. An envelope the verifier produced has nothing withheld, so for it this changes nothing.
    """
    if isinstance(envelope, dict):
        payload = envelope.get("result_payload")
        if isinstance(payload, dict):
            payload["verification_status"] = status
        if status == "resolved":
            withheld = envelope.pop("withheld_outcome_prefix", None)
            if isinstance(withheld, str) and withheld:
                envelope["summary_text"] = f"{withheld}{envelope.get('summary_text') or ''}"


async def build_provisional_envelope(inputs: FinalizeInputs) -> Optional[Dict[str, Any]]:
    """Build the fast, no-LLM finalizer envelope for immediate broadcast.

    Passing ``llm_model=None`` deterministically skips ``evaluate_finalizer_with_llm``
    (same code path local models already use), so this is cheap. Returns ``None`` only
    if the finalizer itself raises (caller then falls back to legacy recovery).
    """
    try:
        envelope = await finalize_agent_task_result(
            original_prompt=inputs.original_prompt,
            agent_task_id=inputs.agent_task_id,
            active_app=inputs.active_app,
            steps=inputs.steps,
            self_assessment=inputs.self_assessment,
            standardized_messages=inputs.standardized_messages,
            metrics=inputs.metrics,
            success=None,
            llm_model=None,
            is_local_model=True,
            tool_error_history=inputs.tool_error_history,
            read_file_artifacts=inputs.read_file_artifacts,
            evaluation_context=inputs.evaluation_context,
            synthesis_evidence=inputs.synthesis_evidence,
            context_window_exceeded=inputs.context_window_exceeded,
            model_declined=inputs.model_declined,
            stream_notifier=None,
            provisional=True,
        )
    except Exception as exc:
        logger.error("Provisional finalizer call failed: %s", exc, exc_info=True)
        return None
    mark_verification_status(envelope, "pending")
    return envelope


def schedule_outcome_verification(
    *,
    inputs: FinalizeInputs,
    llm_model: Any,
    ws_manager: Any,
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
    previous_task_id: Optional[str],
    cancel_event: Any,
    provisional_envelope: Optional[Dict[str, Any]] = None,
) -> None:
    """Run the LLM outcome evaluation off the critical path and patch the result."""
    task = asyncio.create_task(
        _run_outcome_verification(
            inputs=inputs,
            llm_model=llm_model,
            ws_manager=ws_manager,
            agent_task_id=agent_task_id,
            root_task_id=root_task_id,
            previous_task_id=previous_task_id,
            cancel_event=cancel_event,
            provisional_envelope=provisional_envelope,
        ),
        name=f"outcome-verification-{agent_task_id or 'unknown'}",
    )
    _PENDING_VERIFICATIONS.add(task)
    task.add_done_callback(_PENDING_VERIFICATIONS.discard)
    tracked_ids = {tid for tid in (agent_task_id, root_task_id) if isinstance(tid, str) and tid}
    for tid in tracked_ids:
        _PENDING_VERIFICATION_IDS[tid] = _PENDING_VERIFICATION_IDS.get(tid, 0) + 1
    if tracked_ids:
        def _release_tracked_ids(_done: asyncio.Task, ids: Set[str] = tracked_ids) -> None:
            for tid in ids:
                remaining = _PENDING_VERIFICATION_IDS.get(tid, 0) - 1
                if remaining > 0:
                    _PENDING_VERIFICATION_IDS[tid] = remaining
                else:
                    _PENDING_VERIFICATION_IDS.pop(tid, None)

        task.add_done_callback(_release_tracked_ids)
    if inputs.is_local_model:
        _LOCAL_VERIFICATIONS.add(task)
        task.add_done_callback(_LOCAL_VERIFICATIONS.discard)


async def _run_outcome_verification(
    *,
    inputs: FinalizeInputs,
    llm_model: Any,
    ws_manager: Any,
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
    previous_task_id: Optional[str],
    cancel_event: Any,
    provisional_envelope: Optional[Dict[str, Any]] = None,
) -> None:
    def _run_was_canceled() -> bool:
        return bool(cancel_event is not None and hasattr(cancel_event, "is_set") and cancel_event.is_set())

    # A canceled run keeps its canceled status; nothing is persisted or broadcast for it.
    if _run_was_canceled():
        return

    reasoning = _VerifierReasoningRecorder(ws_manager, agent_task_id)
    refined: Optional[Dict[str, Any]] = None
    resolution_note = ""
    try:
        refined = await asyncio.wait_for(
            finalize_agent_task_result(
                original_prompt=inputs.original_prompt,
                agent_task_id=inputs.agent_task_id,
                active_app=inputs.active_app,
                steps=inputs.steps,
                self_assessment=inputs.self_assessment,
                standardized_messages=inputs.standardized_messages,
                metrics=inputs.metrics,
                success=None,
                llm_model=llm_model,
                is_local_model=inputs.is_local_model,
                tool_error_history=inputs.tool_error_history,
                read_file_artifacts=inputs.read_file_artifacts,
                evaluation_context=inputs.evaluation_context,
                synthesis_evidence=inputs.synthesis_evidence,
                context_window_exceeded=inputs.context_window_exceeded,
                model_declined=inputs.model_declined,
                stream_notifier=None,
                agent_final_answer=inputs.agent_final_answer,
                evaluator_timeout_seconds=(
                    LOCAL_EVALUATOR_TIMEOUT_SECONDS if inputs.is_local_model else None
                ),
                on_verifier_reasoning=reasoning.record,
            ),
            timeout=_VERIFICATION_OUTER_TIMEOUT_SECONDS,
        )
    except asyncio.CancelledError:
        await asyncio.shield(
            _resolve_with_provisional(
                provisional_envelope, ws_manager, agent_task_id, root_task_id, previous_task_id, reasoning
            )
        )
        raise
    except asyncio.TimeoutError:
        resolution_note = "timed out"
    except Exception as exc:
        logger.error("Async outcome verification failed for %s: %s", agent_task_id, exc, exc_info=True)
        resolution_note = "failed"

    if _run_was_canceled():
        return

    if not isinstance(refined, dict):
        logger.warning(
            "Outcome verification %s for %s; resolving with the provisional outcome",
            resolution_note or "returned no verdict",
            agent_task_id,
        )
        await _resolve_with_provisional(
            provisional_envelope, ws_manager, agent_task_id, root_task_id, previous_task_id, reasoning
        )
        return

    pending_work = refined.pop("pending_work", None)
    continuation = refined.pop("continuation", None)
    checklist_review = refined.pop("checklist_review", None)
    if isinstance(checklist_review, dict):
        await _apply_checklist_signoff(checklist_review, root_task_id, agent_task_id)
    else:
        _log_no_checklist_decisions(agent_task_id)
    if inputs.model_declined is not None:
        # A turn that started again would send the same conversation to the same model and be declined the same way
        logger.info("Not scheduling a follow-up or continuation for %s: the model declined to continue", agent_task_id)
    elif inputs.delegation_gated:
        # The outcome check calls a run that only offered an agent incomplete, and a continuation or follow-up would then do the work the user has not approved.
        logger.info("Not scheduling a follow-up or continuation for %s: the user has not approved starting agents from this view", agent_task_id)
    elif isinstance(pending_work, dict):
        follow_up = await schedule_follow_up_for_pending_work(
            root_task_id=root_task_id,
            source_agent_task_id=agent_task_id,
            pending_work=pending_work,
        )
        if follow_up is not None:
            apply_waiting_state(refined, follow_up)
    elif isinstance(continuation, str) and continuation:
        gap_follow_up = await schedule_gap_continuation(
            root_task_id=root_task_id,
            source_agent_task_id=agent_task_id,
            instructions=continuation,
        )
        if gap_follow_up is not None:
            apply_continuation_note(refined, gap_follow_up)
    mark_verification_status(refined, "resolved")
    await reasoning.close()
    await _persist_refined_outcome(agent_task_id, refined, reasoning.segment())
    await _broadcast_outcome_update(
        ws_manager=ws_manager,
        agent_task_id=agent_task_id,
        root_task_id=root_task_id,
        previous_task_id=previous_task_id,
        refined=refined,
    )


def _log_no_checklist_decisions(agent_task_id: Optional[str]) -> None:
    """Record that the verifier changed nothing on the checklist, so a checklist that stays stale can be told apart from one the verifier never reached."""
    try:
        from ..runtime.agent_checklist_signoff import decision_logger

        decision_logger.info("Checklist sign-off for %s: the verifier made no checklist decisions", agent_task_id)
    except Exception:
        logger.debug("Could not log the empty checklist sign-off for %s", agent_task_id, exc_info=True)


async def _apply_checklist_signoff(review: Dict[str, Any], root_task_id: Optional[str], agent_task_id: Optional[str]) -> None:
    """Apply the verifier's checklist decisions. A failure here never changes or delays the verified outcome."""
    try:
        from api.dependencies import get_sqlite_knowledge_service

        from ..runtime.agent_checklist_signoff import apply_checklist_review

        summary = await apply_checklist_review(
            get_sqlite_knowledge_service(), {"root_task_id": root_task_id, "agent_task_id": agent_task_id}, review
        )
        logger.info("Checklist sign-off for %s: %s", agent_task_id, summary)
    except Exception:
        logger.warning("Checklist sign-off failed for %s", agent_task_id, exc_info=True)


async def _resolve_with_provisional(
    provisional_envelope: Optional[Dict[str, Any]],
    ws_manager: Any,
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
    previous_task_id: Optional[str],
    reasoning: "_VerifierReasoningRecorder",
) -> None:
    """Publish the deterministic outcome as final when the verifier could not produce a verdict."""
    await reasoning.close()
    if not isinstance(provisional_envelope, dict):
        return
    resolved = copy.deepcopy(provisional_envelope)
    mark_verification_status(resolved, "resolved")
    await _persist_refined_outcome(agent_task_id, resolved, reasoning.segment())
    await _broadcast_outcome_update(
        ws_manager=ws_manager,
        agent_task_id=agent_task_id,
        root_task_id=root_task_id,
        previous_task_id=previous_task_id,
        refined=resolved,
    )


class _VerifierReasoningRecorder:
    """Streams the verifier's reasoning on the agent-loop's thinking channel and keeps the final text so it can be persisted with the task."""

    def __init__(self, ws_manager: Any, agent_task_id: Optional[str]) -> None:
        self._ws_manager = ws_manager
        self._agent_task_id = agent_task_id
        self._text = ""
        self._complete = False
        self._closed = False

    async def record(self, text: str, complete: bool) -> None:
        if self._closed:
            return
        self._text = text
        self._complete = complete
        await self._broadcast(text, complete)

    async def close(self) -> None:
        if self._closed:
            return
        if self._text and not self._complete:
            self._complete = True
            await self._broadcast(self._text, True)
        self._closed = True

    def segment(self) -> Optional[Dict[str, Any]]:
        if not self._text.strip():
            return None
        return {
            "iteration": VERIFIER_THINKING_ITERATION,
            "text": self._text,
            "is_complete": True,
            "recorded_at": datetime.now().isoformat(),
        }

    async def _broadcast(self, text: str, complete: bool) -> None:
        if self._ws_manager is None or not hasattr(self._ws_manager, "broadcast"):
            return
        event = {
            "event_type": "agent_progress_update",
            "execution_method": "dynamic_agent",
            "agent_task_id": self._agent_task_id,
            "timestamp": datetime.now().isoformat(),
            "thinking": text,
            "thinking_complete": complete,
            "thinking_iteration": VERIFIER_THINKING_ITERATION,
        }
        try:
            await self._ws_manager.broadcast(event)
        except Exception as exc:
            logger.debug("Verifier reasoning broadcast failed (non-fatal): %s", exc)


async def _persist_refined_outcome(
    agent_task_id: Optional[str],
    refined: Dict[str, Any],
    verifier_thinking: Optional[Dict[str, Any]] = None,
) -> None:
    """Merge the refined finalizer result into the stored record without clobbering
    agent_output / execution_timeline (mirrors the merge in handle_checkpoint_request)."""
    if not agent_task_id:
        return
    try:
        from api.dependencies import get_sqlite_knowledge_service

        knowledge_service = get_sqlite_knowledge_service()
        existing_data: Dict[str, Any] = {}
        try:
            existing = await knowledge_service.agent_task_service._queries.get_agent_task(agent_task_id)
            if existing and existing.result_data:
                if isinstance(existing.result_data, dict):
                    existing_data = dict(existing.result_data)
                elif isinstance(existing.result_data, str):
                    import json as _json
                    existing_data = _json.loads(existing.result_data)
        except Exception:
            existing_data = {}

        existing_data["finalizer_result"] = refined
        existing_data["final_envelope"] = refined
        if isinstance(refined.get("result_payload"), dict):
            existing_data["result_payload"] = refined.get("result_payload")
        if verifier_thinking:
            from ..finalization.task_state_persistence import normalize_thinking_history

            existing_data["thinking_history"] = normalize_thinking_history(
                [*normalize_thinking_history(existing_data.get("thinking_history")), verifier_thinking]
            )
        summary = refined.get("summary_text")
        if summary:
            existing_data["message"] = summary

        status = "completed" if refined.get("success") else "failed"
        await knowledge_service.agent_task_service.update_agent_task_status(
            agent_task_id=agent_task_id,
            status=status,
            result_data=existing_data,
        )
        if existing and summary:
            timeline = list(existing.execution_timeline or [])
            payload = refined.get("result_payload") or {}
            updated_timeline = []
            replaced_final_summary = False
            for entry in timeline:
                if not isinstance(entry, dict) or entry.get("id") != "final_summary":
                    updated_timeline.append(entry)
                    continue
                updated_timeline.append({
                    **entry,
                    "body": summary,
                    "metadata": {
                        **(entry.get("metadata") or {}),
                        "source": "finalizer",
                        "files": payload.get("files") if isinstance(payload, dict) else [],
                        "steps": payload.get("steps") if isinstance(payload, dict) else None,
                        "outcome": payload.get("outcome") if isinstance(payload, dict) else None,
                        "outcome_reason": payload.get("outcome_reason") if isinstance(payload, dict) else None,
                        "verification_status": payload.get("verification_status") if isinstance(payload, dict) else None,
                    },
                })
                replaced_final_summary = True
            if replaced_final_summary:
                await knowledge_service.agent_task_service._mutations.update_execution_timeline(
                    agent_task_id=agent_task_id,
                    timeline=updated_timeline,
                )
    except Exception as exc:
        logger.warning("Failed to persist refined outcome for %s: %s", agent_task_id, exc)


async def _broadcast_outcome_update(
    *,
    ws_manager: Any,
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
    previous_task_id: Optional[str],
    refined: Dict[str, Any],
) -> None:
    """Emit a non-terminal update the frontend applies in place. Broadcast directly
    (not via WorkflowStatusNotifier) to avoid its agent_*-prefixed timeline attachment."""
    if ws_manager is None:
        return
    payload = refined.get("result_payload") or {}
    message: Dict[str, Any] = {
        "event_type": "agent_task_outcome_update",
        "success": bool(refined.get("success")),
        "result": refined.get("summary_text", ""),
        "outcome": (payload.get("outcome") if isinstance(payload, dict) else None),
        "outcome_reason": (payload.get("outcome_reason") if isinstance(payload, dict) else None),
        "result_payload": payload,
    }
    if agent_task_id:
        message["agent_task_id"] = agent_task_id
    if root_task_id:
        message["root_task_id"] = root_task_id
    if previous_task_id:
        message["previous_task_id"] = previous_task_id
    try:
        await ws_manager.broadcast(message)
    except Exception as exc:
        logger.warning("Failed to broadcast outcome update for %s: %s", agent_task_id, exc)
