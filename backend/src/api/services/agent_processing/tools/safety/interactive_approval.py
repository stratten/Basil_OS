"""
Interactive command approval via WebSocket.

Manages user approval prompts and responses for command execution.
"""

import asyncio
import time
from typing import Dict, Any, Optional, Tuple

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.execution_approvals.repository import (
    ExecutionApprovalConflictError,
    ExecutionApprovalPersistenceError,
)
from api.core.logging.api_logger import api_logger
from api.core.models.preferences import ApprovalTimeoutBehavior
from api.services.agent_processing.lifecycle.runtime.agent_timeline_contract import timeline_timestamp
from api.services.agent_processing.lifecycle.runtime.timeline_persistence import persist_timeline_entry
from api.services.agent_processing.lifecycle.runtime.user_interaction_timeline import (
    build_response_time_limit,
    record_user_interaction_asked,
    record_user_interaction_resolved,
)
from api.services.agent_processing.shared.workflow_budget_pause import pause_workflow_budget
from api.services.conversation.conversation_agent_turn_lifecycle import (
    clear_conversation_agent_attention,
    publish_conversation_agent_attention,
)
from api.services.websocket_connection_manager import broadcast_json_text

from .approval_override import resolve_tool_execution_settings
from .approval_presentation import approval_presentation_fields, record_whitelist_eligibility
from .models import ExecutionApprovalDecision
from .whitelist_pattern_selection import advice_pattern, select_remember_pattern

# The backend's log handlers sit on the "api.main" logger and it does not propagate, so only its children reach the log file. Approval waits and approval failures were previously dropped from it.
logger = api_logger.getChild("interactive_approval")


def _approval_time_limit(timeout_seconds: float, timeout_behavior: ApprovalTimeoutBehavior) -> Dict[str, Any] | None:
    """The countdown the user sees for an approval, or None when the approval waits until they answer."""
    if timeout_behavior == ApprovalTimeoutBehavior.WAIT_FOREVER:
        return None
    on_timeout = "deny_and_retry" if timeout_behavior == ApprovalTimeoutBehavior.RETRY_ALTERNATIVE else "deny"
    try:
        return build_response_time_limit(timeout_seconds, on_timeout)
    except ValueError:
        return None


class InteractiveApprovalManager:
    """
    Manages interactive approval flow via WebSocket.

    Handles approval requests, user responses, and maintains state of
    pending approvals across service instances.
    """

    _pending_approvals: Dict[str, asyncio.Future] = {}
    _processing_approvals: set = set()
    # The optional note the user typed with a decision, keyed by approval id. It is stored just before the waiting run is released and removed by that run, so it never outlives the approval.
    _decision_notes: Dict[str, str] = {}
    # Waiting cards that a task's auto-approve switch may approve, mapped to the chain root they belong to. Whether a card qualifies is decided when it is created, while its full context is still in hand, because the stored record does not keep flags such as require_explicit_approval.
    _auto_approvable_roots: Dict[str, str] = {}

    def __init__(self, websocket_manager, generalizer):
        self.websocket_manager = websocket_manager
        self.generalizer = generalizer

    async def _broadcast(self, event: Dict[str, Any]) -> None:
        """Send an event to the connected clients.

        The decision route can build its service without a websocket manager, so resolution events fall back to the process-wide connection set instead of dereferencing a missing manager.
        """
        if self.websocket_manager is not None:
            await self.websocket_manager.broadcast(event)
        else:
            await broadcast_json_text(event, log=logger)

    async def request_approval(
        self,
        command: str,
        decision: ExecutionApprovalDecision,
        context: Dict[str, Any],
        note_sink: Optional[Dict[str, str]] = None,
        auto_approve_root: Optional[str] = None,
    ) -> Tuple[bool, bool, str]:
        """Request user approval for a command via WebSocket and wait for response.

        ``auto_approve_root`` names the chain whose auto-approve switch may approve this card if the user turns the switch on while the card is waiting. It is the root the approval service resolved, which can come from the running agent when the caller's context does not carry one, so it is passed in rather than re-derived here. ``None`` marks a card the switch may never approve.

        When the user typed a note with their decision it is placed in ``note_sink["user_note"]``.
        """
        agent_task_id = context.get("agent_task_id")
        if not isinstance(agent_task_id, str) or not agent_task_id.strip():
            logger.error("Execution approval requested without a durable agent_task_id")
            return (False, False, "approval_unavailable")

        agent_task_id = agent_task_id.strip()
        root_task_id = context.get("root_task_id") or agent_task_id
        if not isinstance(root_task_id, str) or not root_task_id.strip():
            root_task_id = agent_task_id

        approval_id: str | None = None
        future: asyncio.Future | None = None
        persisted_revision = 0

        try:
            # The pattern is chosen once, here: the agent's proposal when it is a valid leading run of this command's words, otherwise the heuristic. The card shows it, the durable record keeps it, and the remember step stores it.
            generalized_pattern = select_remember_pattern(
                command,
                advice_pattern(context.get("whitelist_advice")),
                self.generalizer,
            ).pattern

            from .risk_assessment import RiskAssessor

            risk_assessor = RiskAssessor()
            risk_metadata = risk_assessor.get_risk_metadata(command)

            presentation = approval_presentation_fields(command, generalized_pattern, context)
            _exec_settings = resolve_tool_execution_settings(context)
            _timeout_seconds = _exec_settings.approval_timeout_seconds
            _timeout_behavior = _exec_settings.timeout_behavior
            time_limit = _approval_time_limit(_timeout_seconds, _timeout_behavior)
            render_context = {
                "cwd": context.get("cwd"),
                "source": context.get("source", "shell_service"),
                "description": context.get(
                    "description",
                    "Command requires approval before execution",
                ),
                "risk_metadata": risk_metadata,
                **presentation,
            }
            if time_limit:
                render_context["time_limit"] = time_limit
            execution_type = context.get("execution_type", "shell")
            script_content = context.get("script_content")

            from api.dependencies import get_sqlite_knowledge_service

            knowledge_service = get_sqlite_knowledge_service()
            try:
                persisted = await knowledge_service.execution_approval_repository.create_pending_approval(
                    agent_task_id=agent_task_id,
                    root_task_id=root_task_id.strip(),
                    execution_type=execution_type,
                    command=command,
                    reason=decision.reason,
                    risk_level=decision.risk_level,
                    generalized_pattern=generalized_pattern,
                    render_context=render_context,
                    script_content=script_content if isinstance(script_content, str) else None,
                )
                approval_id = str(persisted["id"])
                persisted_revision = int(persisted["revision"])
            except (ExecutionApprovalConflictError, ExecutionApprovalPersistenceError) as exc:
                logger.error("Failed to persist execution approval for %s: %s", agent_task_id, exc)
                return (False, False, "approval_unavailable")
            except Exception:
                logger.exception("Failed to persist execution approval for %s", agent_task_id)
                return (False, False, "approval_unavailable")

            future = asyncio.Future()
            InteractiveApprovalManager._pending_approvals[approval_id] = future
            if auto_approve_root:
                InteractiveApprovalManager._auto_approvable_roots[approval_id] = auto_approve_root

            try:
                await persist_timeline_entry(
                    agent_task_id,
                    {
                        "id": f"approval-wait-{approval_id}",
                        "type": "activity",
                        "title": "Waiting for your approval",
                        "phase": "approval_waiting",
                        "state": "waiting",
                        "timestamp": timeline_timestamp(),
                    },
                )
            except Exception:
                logger.exception("Failed to persist approval-wait activity for %s", approval_id)
                try:
                    await knowledge_service.execution_approval_repository.cancel_pending_approval(
                        approval_id=approval_id,
                        expected_revision=persisted_revision,
                    )
                except Exception:
                    logger.exception(
                        "Failed to cancel execution approval %s after timeline persistence failure",
                        approval_id,
                    )
                return (False, False, "approval_unavailable")

            # If an ephemeral surface_steering task ever reaches an interactive approval gate, promote it immediately so the approval prompt is visible to the user rather than stalling silently.
            try:
                from api.services.agent_processing.lifecycle.execution_graph.execution_options import (
                    is_surface_steering_task,
                    promote_ephemeral_task_sync,
                )
                if is_surface_steering_task(agent_task_id):
                    promote_ephemeral_task_sync(
                        self.knowledge_service.db_path,
                        agent_task_id=agent_task_id,
                    )
            except Exception:
                logger.debug("Surface steering auto-promotion before approval skipped", exc_info=True)

            await record_user_interaction_asked(
                agent_task_id,
                interaction_id=approval_id,
                kind="approval",
                prompt=command,
                input_type=execution_type,
                broadcast=self.websocket_manager.broadcast,
                time_limit=time_limit,
                presentation={**presentation, "script_content": script_content},
            )

            try:
                await publish_conversation_agent_attention(agent_task_id, approval_id)
            except Exception:
                logger.exception(
                    "Failed to project execution approval attention for %s",
                    approval_id,
                )

            approval_event: Dict[str, Any] = {
                "event_type": "execution_approval_request",
                "approval_id": approval_id,
                "command": command,
                "reason": decision.reason,
                "risk_level": decision.risk_level,
                "generalized_pattern": generalized_pattern,
                "context": {
                    "cwd": render_context.get("cwd"),
                    "source": render_context.get("source"),
                    "description": render_context.get("description"),
                    **presentation,
                    **({"time_limit": time_limit} if time_limit else {}),
                },
                "options": {
                    "risk_level": decision.risk_level,
                    "reason": decision.reason,
                    "show_remember": bool(presentation["whitelist"]["eligible"]),
                },
                "risk_metadata": risk_metadata,
                "revision": persisted_revision,
                "agent_task_id": agent_task_id,
                "execution_type": execution_type,
            }
            if script_content:
                approval_event["script_content"] = script_content

            try:
                await self.websocket_manager.broadcast(approval_event)
            except Exception as exc:
                logger.error("Failed to broadcast execution approval %s: %s", approval_id, exc)
                try:
                    await knowledge_service.execution_approval_repository.cancel_pending_approval(
                        approval_id=approval_id,
                        expected_revision=persisted_revision,
                    )
                except Exception:
                    logger.exception("Failed to cancel durable approval after broadcast failure")
                try:
                    await clear_conversation_agent_attention(agent_task_id, approval_id)
                except Exception:
                    logger.exception(
                        "Failed to clear execution approval attention after broadcast failure for %s",
                        approval_id,
                    )
                if approval_id in InteractiveApprovalManager._pending_approvals:
                    pending = InteractiveApprovalManager._pending_approvals.pop(approval_id)
                    if not pending.done():
                        pending.cancel()
                return (False, False, "approval_unavailable")

            logger.info("Sent command approval request: %s for command: %s", approval_id, command)
            logger.info("Generalized pattern for whitelisting: %s", generalized_pattern)

            try:
                logger.info(
                    "Waiting for approval response for: %s (timeout_behavior=%s, timeout=%ss)",
                    approval_id,
                    _timeout_behavior.value,
                    _timeout_seconds,
                )
                wait_start = time.time()

                with pause_workflow_budget("execution_approval"):
                    if _timeout_behavior == ApprovalTimeoutBehavior.WAIT_FOREVER:
                        result = await future
                    else:
                        result = await asyncio.wait_for(future, timeout=float(_timeout_seconds))

                wait_duration = time.time() - wait_start
                logger.info("Received approval response after %.2fs: %s", wait_duration, type(result))
                logger.info("Approval tuple: approved=%s", result[0] if result else "N/A")

                user_note = InteractiveApprovalManager._decision_notes.pop(approval_id, "")
                if user_note and note_sink is not None:
                    note_sink["user_note"] = user_note
                return result

            except asyncio.TimeoutError:
                logger.warning(
                    "Command approval timed out after %ss: %s",
                    _timeout_seconds,
                    approval_id,
                )
                try:
                    await knowledge_service.execution_approval_repository.cancel_pending_approval(
                        approval_id=approval_id,
                        expected_revision=persisted_revision,
                    )
                except ExecutionApprovalConflictError:
                    logger.info("Approval %s was resolved while its timeout was expiring", approval_id)
                await record_user_interaction_resolved(
                    agent_task_id,
                    interaction_id=approval_id,
                    status="timed_out",
                    broadcast=self.websocket_manager.broadcast,
                )
                try:
                    await clear_conversation_agent_attention(agent_task_id, approval_id)
                except Exception:
                    logger.exception(
                        "Failed to clear execution approval attention after timeout for %s",
                        approval_id,
                    )
                if _timeout_behavior == ApprovalTimeoutBehavior.RETRY_ALTERNATIVE:
                    return (False, False, "timeout_retry_hint")
                return (False, False, "timeout_denied")

            except asyncio.CancelledError:
                # Either the surrounding task is being canceled (re-raise after cleanup) or the durable approval was retired by cancel/retry, which cancels only this future (report it as unavailable instead of leaking CancelledError out of a task nobody canceled).
                current_task = asyncio.current_task()
                task_is_canceling = bool(current_task is not None and current_task.cancelling())
                try:
                    await knowledge_service.execution_approval_repository.cancel_pending_approval(
                        approval_id=approval_id,
                        expected_revision=persisted_revision,
                    )
                except Exception:
                    logger.info(
                        "Approval %s was already resolved or retired when its waiter was interrupted",
                        approval_id,
                    )
                try:
                    await clear_conversation_agent_attention(agent_task_id, approval_id)
                except Exception:
                    logger.exception(
                        "Failed to clear execution approval attention after interruption for %s",
                        approval_id,
                    )
                resolution = record_user_interaction_resolved(
                    agent_task_id,
                    interaction_id=approval_id,
                    status="canceled",
                    broadcast=self.websocket_manager.broadcast,
                )
                if task_is_canceling:
                    # The run is ending; the waiting card must not outlive it, so the resolution is shielded from the cancellation that is unwinding this task.
                    try:
                        await asyncio.shield(resolution)
                    except asyncio.CancelledError:
                        pass
                    except Exception:
                        logger.exception("Failed to record canceled interaction for %s", approval_id)
                    raise
                await resolution
                logger.info("Approval %s was retired while waiting; reporting it as unavailable", approval_id)
                return (False, False, "approval_unavailable")

        finally:
            if approval_id and approval_id in InteractiveApprovalManager._pending_approvals:
                del InteractiveApprovalManager._pending_approvals[approval_id]
            if approval_id:
                InteractiveApprovalManager._decision_notes.pop(approval_id, None)
                InteractiveApprovalManager._auto_approvable_roots.pop(approval_id, None)

    async def handle_approval_response(
        self,
        approval_id: str,
        approved: bool,
        remember: bool = False,
        pattern_type: str = "exact",
        *,
        agent_task_id: str | None = None,
        expected_revision: int | None = None,
        user_note: str | None = None,
    ) -> None:
        """Process user's approval response from frontend."""
        handler_start = time.time()
        logger.info(
            "handle_approval_response called: approval_id=%s, approved=%s, remember=%s",
            approval_id,
            approved,
            remember,
        )

        if approval_id in InteractiveApprovalManager._processing_approvals:
            logger.warning("Approval %s is already being processed, ignoring duplicate request", approval_id)
            return

        from api.dependencies import get_sqlite_knowledge_service

        knowledge_service = get_sqlite_knowledge_service()
        durable_record = await knowledge_service.execution_approval_repository.get_approval(approval_id)
        if durable_record is None:
            raise ExecutionApprovalConflictError(
                f"execution approval {approval_id!r} is not pending"
            )
        if durable_record["status"] != "pending":
            raise ExecutionApprovalConflictError(
                f"execution approval {approval_id!r} is not pending "
                f"(status={durable_record['status']!r})"
            )

        if remember and not record_whitelist_eligibility(durable_record).eligible:
            logger.warning("Ignoring remember choice for approval %s: its pattern can never be remembered", approval_id)
            remember = False

        task_id = str(durable_record["agent_task_id"])
        if agent_task_id and durable_record["agent_task_id"] != agent_task_id:
            raise ExecutionApprovalConflictError(
                f"execution approval {approval_id!r} does not belong to agent task {agent_task_id!r}"
            )
        revision = expected_revision if expected_revision is not None else int(durable_record["revision"])
        future = InteractiveApprovalManager._pending_approvals.get(approval_id)
        if future is None or future.done():
            raise ExecutionApprovalConflictError(
                f"execution approval {approval_id!r} is not active in this process"
            )

        InteractiveApprovalManager._processing_approvals.add(approval_id)
        try:
            await knowledge_service.execution_approval_repository.resolve_pending_approval(
                approval_id=approval_id,
                agent_task_id=task_id,
                expected_revision=revision,
                approved=approved,
                remember_choice=remember,
                pattern_type=pattern_type,
            )
            # The durable decision is committed, so the waiting run must be released even if the bookkeeping below fails; otherwise the approval can never be decided again (it is no longer pending) and the run waits forever.
            try:
                try:
                    await clear_conversation_agent_attention(task_id, approval_id)
                except Exception:
                    logger.exception(
                        "Failed to clear execution approval attention for %s",
                        approval_id,
                    )

                await persist_timeline_entry(
                    task_id,
                    {
                        "id": (
                            f"approval-granted-{approval_id}"
                            if approved
                            else f"approval-denied-{approval_id}"
                        ),
                        "type": "activity",
                        "title": "Approval granted" if approved else "Approval denied",
                        "phase": "approval_waiting",
                        "state": "completed" if approved else "failed",
                        "timestamp": timeline_timestamp(),
                    },
                )
                await record_user_interaction_resolved(
                    task_id,
                    interaction_id=approval_id,
                    status="approved" if approved else "denied",
                    response=(user_note or "").strip() or None,
                    broadcast=self._broadcast,
                )
            except Exception:
                logger.exception("Failed to record the resolution of execution approval %s", approval_id)
            finally:
                if not future.done():
                    cleaned_note = (user_note or "").strip()
                    if cleaned_note:
                        InteractiveApprovalManager._decision_notes[approval_id] = cleaned_note
                    future.set_result((approved, remember, pattern_type))
        finally:
            InteractiveApprovalManager._processing_approvals.discard(approval_id)

        handler_duration = time.time() - handler_start
        logger.info("handle_approval_response completed in %.2fs total", handler_duration)

    @classmethod
    def cancel_pending_future(cls, approval_id: str) -> bool:
        """Stop the local waiter after its durable approval was retired."""
        future = cls._pending_approvals.pop(approval_id, None)
        if future is None:
            return False
        if not future.done():
            future.cancel()
        return True

    @classmethod
    def auto_approvable_pending_ids(cls, root_task_id: str) -> list[str]:
        """The cards still waiting for this chain that its auto-approve switch may approve."""
        return [
            approval_id
            for approval_id, root in list(cls._auto_approvable_roots.items())
            if root == root_task_id and cls.has_pending_future(approval_id)
        ]

    @classmethod
    def has_pending_future(cls, approval_id: str) -> bool:
        future = cls._pending_approvals.get(approval_id)
        return future is not None and not future.done()
