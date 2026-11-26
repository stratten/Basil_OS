"""User approval for an Agent Task deleting other Agent Tasks.

One native approval card covers a whole batch and lists exactly which chains will be deleted. The card is skipped only when the calling task's Auto-approve switch is on, which is the user's own way of letting that task run without asking. Nothing else skips it: not "always approve" mode, not a remembered pattern, and not a read-only judgment, because deleting history cannot be undone.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .denial_guidance import format_denial_guidance
from .task_auto_approve import is_task_auto_approve_enabled

logger = logging.getLogger(__name__)

APPROVAL_EXECUTION_TYPE = "agent_task_deletion"
APPROVAL_SOURCE = "agent_task_management"
MAX_LISTED_TASKS = 25
_TITLE_PREVIEW_CHARS = 100


def deletion_card_command(tasks: Sequence[Dict[str, Any]]) -> str:
    """The readable text of the card: how many chains go, how many turns that is, and one line per chain."""
    total_turns = sum(int(task.get("turns", 1)) for task in tasks)
    noun = "task" if len(tasks) == 1 else "tasks"
    lines = [f"Basil Agent Tasks: delete {len(tasks)} {noun} ({total_turns} turn{'s' if total_turns != 1 else ''} in all)"]
    for task in tasks[:MAX_LISTED_TASKS]:
        title = " ".join(str(task.get("title") or "Untitled task").split())[:_TITLE_PREVIEW_CHARS]
        turns = int(task.get("turns", 1))
        extra = f", {turns} turns" if turns > 1 else ""
        lines.append(f'- "{title}" ({task.get("status") or "unknown"}{extra}) {task["id"]}')
    hidden = len(tasks) - MAX_LISTED_TASKS
    if hidden > 0:
        lines.append(f"- and {hidden} more")
    return "\n".join(lines)


def deletion_card_purpose(tasks: Sequence[Dict[str, Any]], reason: Optional[str]) -> str:
    total_turns = sum(int(task.get("turns", 1)) for task in tasks)
    noun = "Agent Task" if len(tasks) == 1 else "Agent Tasks"
    sentence = (
        f"The agent wants to permanently delete {len(tasks)} {noun}, including every follow-up turn in each ({total_turns} turn{'s' if total_turns != 1 else ''} altogether), with their results. "
        "Deleted tasks cannot be brought back. Nothing is deleted unless you approve."
    )
    cleaned = " ".join((reason or "").split())[:300]
    return f"{sentence} The agent's reason: {cleaned}" if cleaned else sentence


async def request_task_deletion_approval(
    *,
    tasks: Sequence[Dict[str, Any]],
    reason: Optional[str],
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
) -> Tuple[bool, str]:
    """Ask the user to approve deleting these chains; returns whether to go ahead and a sentence the agent can report.

    ``tasks`` holds one entry per chain with ``id``, ``title``, ``status`` and ``turns``. A failure to ask counts as a denial.
    """
    runtime_context: Dict[str, Any] = {}
    try:
        from api.services.agent_processing.shared.agent_runtime_context import get_current_agent_context

        current = get_current_agent_context()
        if isinstance(current, dict):
            runtime_context = current
    except Exception as exc:
        logger.debug("Could not read the agent runtime context for a task deletion approval: %s", exc)

    task_id = agent_task_id or runtime_context.get("agent_task_id")
    root_id = root_task_id or runtime_context.get("root_task_id") or task_id
    if is_task_auto_approve_enabled(root_id):
        return True, "Auto-approve is on for this task, so no card was shown."
    if not task_id:
        return False, "There is no running task to ask on behalf of, so nothing was deleted."

    try:
        from .execution_approval_service import ExecutionApprovalService
    except Exception as exc:
        logger.warning("ExecutionApprovalService unavailable; denying task deletion (%s)", exc)
        return False, "Approval is unavailable, so nothing was deleted."

    approval_service = ExecutionApprovalService(websocket_manager=runtime_context.get("websocket_manager"))
    count = len(tasks)
    context: Dict[str, Any] = {
        "source": APPROVAL_SOURCE,
        "execution_type": APPROVAL_EXECUTION_TYPE,
        "description": f"The agent wants to delete {count} Agent Task{'s' if count != 1 else ''}",
        "purpose": deletion_card_purpose(tasks, reason),
        "purpose_source": "basil",
        "risk_level": "high",
        # Skips "always approve", read-only approval and remembered patterns. The switch above is the only skip.
        "require_explicit_approval": True,
        "agent_task_id": task_id,
    }
    if root_id:
        context["root_task_id"] = root_id
    try:
        outcome = await approval_service.request_approval_with_outcome(deletion_card_command(tasks), context)
    except Exception as exc:
        logger.warning("Task deletion approval flow raised; denying: %s", exc)
        return False, "Approval could not be requested, so nothing was deleted."
    if outcome.approved:
        return True, "The user approved the deletion."
    guidance = format_denial_guidance(getattr(outcome, "user_note", ""))
    guidance_sentence = f" {guidance}" if guidance else ""
    if outcome.status == "user_denied":
        return False, f"The user declined, so nothing was deleted.{guidance_sentence} Tell the user nothing was deleted, and offer to archive the tasks instead if that would help."
    if outcome.status == "approval_timed_out":
        return False, "The user did not answer in time, so nothing was deleted. Tell the user and ask whether to try again."
    return False, f"The deletion was not approved ({outcome.status}), so nothing was deleted."


__all__: List[str] = ["deletion_card_command", "request_task_deletion_approval"]
