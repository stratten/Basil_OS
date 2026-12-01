"""Leaves a record in the run for every command Basil's own settings approved without asking.

A command the user approves by hand is recorded as an exchange the run shows, so the person can look back at exactly what was approved. A command approved by a setting (always approve, the task's auto-approve switch, read-only, remembered, or inside the task workspace) used to leave only an ordinary tool step among the run's other updates. This records the same kind of exchange for it, marked ``automatic`` so the interface says Basil's settings approved it rather than the user.
"""

import uuid
from typing import Any, Mapping, Optional

from api.core.logging.api_logger import api_logger
from api.core.security.secret_redaction import redact_secrets
from api.services.agent_processing.lifecycle.runtime.user_interaction_timeline import (
    Broadcast,
    record_user_interaction_entry,
)

from .approval_presentation import approval_presentation_fields
from .command_generalization import CommandGeneralizer
from .models import ExecutionApprovalDecision
from .python_read_only_command import classify_python_command_read_only
from .shell_syntax import classify_read_only
from .whitelist_pattern_selection import advice_pattern, select_remember_pattern

logger = api_logger.getChild("automatic_approval_record")

# The timeline is stored with the task and a long run can approve hundreds of commands, so the command text kept for each is bounded.
MAX_RECORDED_COMMAND_CHARS = 4000
_TRUNCATION_MARK = "\n[command shortened]"


def _recorded_command(command: str) -> str:
    """The command as the run shows it: credentials hidden and the length bounded."""
    text = redact_secrets(str(command))
    if len(text) <= MAX_RECORDED_COMMAND_CHARS:
        return text
    return text[:MAX_RECORDED_COMMAND_CHARS] + _TRUNCATION_MARK


def _is_read_only_command(command: str, context: Mapping[str, Any]) -> bool:
    """Whether the command only looks at things, judged by the same read-only checks the read-only setting uses, whatever setting actually approved it. The interface folds a run of these into one monitoring row, so a check on a background job does not fill the thread with a card per poll. Anything the checks cannot prove read-only, or cannot judge, is not flagged."""
    if str(context.get("execution_type") or "shell") != "shell":
        return False
    try:
        if classify_read_only(command).is_read_only:
            return True
        scope = context.get("workspace_scope")
        scope = scope if isinstance(scope, Mapping) else {}
        return classify_python_command_read_only(
            command,
            working_directory=scope.get("cwd"),
            has_env_overrides=bool(scope.get("has_env_overrides")),
        ).is_read_only
    except Exception:
        logger.debug("Could not classify an automatically approved command as read-only", exc_info=True)
        return False


def _explanation_fields(command: str, context: Mapping[str, Any], generalizer: CommandGeneralizer) -> dict[str, Any]:
    """What the agent said the command does, any script it runs, and the content of a send, as the manual approval card carries them. The note that an explanation is missing is dropped, because nothing here asked the agent for one."""
    pattern = select_remember_pattern(command, advice_pattern(context.get("whitelist_advice")), generalizer).pattern
    fields = approval_presentation_fields(command, pattern, context)
    fields.pop("purpose_missing", None)
    if _is_read_only_command(command, context):
        fields["read_only"] = True
    return fields


async def record_automatic_approval(
    command: str,
    decision: ExecutionApprovalDecision,
    context: Optional[Mapping[str, Any]],
    generalizer: CommandGeneralizer,
    broadcast: Optional[Broadcast],
) -> None:
    """Record that ``command`` was approved by a setting, and why; never raises, and records nothing when the caller gave no task to record it on."""
    try:
        supplied = context or {}
        agent_task_id = supplied.get("agent_task_id")
        if not isinstance(agent_task_id, str) or not agent_task_id.strip():
            return
        try:
            presentation = _explanation_fields(command, supplied, generalizer)
        except Exception:
            logger.exception("Could not build the explanation for an automatically approved command")
            presentation = {}
        await record_user_interaction_entry(
            agent_task_id.strip(),
            interaction_id=f"auto-{uuid.uuid4().hex}",
            kind="approval",
            prompt=_recorded_command(command),
            status="approved",
            response=(decision.reason or "").strip() or "Approved by your settings",
            input_type=str(supplied.get("execution_type") or "shell"),
            presentation=presentation,
            broadcast=broadcast,
            automatic=True,
        )
    except Exception:
        logger.exception("Failed to record an automatically approved command")
