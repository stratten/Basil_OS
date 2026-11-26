"""Let an agent find, stop, archive, unarchive and delete other Agent Tasks.

Two tools: ``find_agent_tasks`` (read-only) and ``manage_agent_tasks``. A tool never acts on the chain of the task that is calling it. Deleting asks the user once per batch on a native approval card unless that task's Auto-approve switch is on; every other action needs no card.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Literal, Optional

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, ConfigDict, Field

from api.services.agent_processing.shared.agent_runtime_context import get_current_agent_context

from .agent_task_actions import ACTIONS, MAX_TASKS_PER_CALL, ManagementEnvironment, manage_tasks, resolve_canceler
from .agent_task_listing import MAX_ROWS_PER_CALL, build_filters, chain_detail, find_task_rows

logger = logging.getLogger(__name__)

FIND_TOOL_NAME = "find_agent_tasks"
MANAGE_TOOL_NAME = "manage_agent_tasks"


class FindAgentTasksInput(BaseModel):
    """Which Agent Tasks to list. Every field left out is not applied."""

    model_config = ConfigDict(extra="forbid")

    text: Optional[str] = Field(default=None, max_length=200, description="Words that must all appear in the task's title, request or result preview, in any order.")
    status: Optional[str] = Field(default=None, max_length=40, description="'active' for anything still running or waiting, or one exact status such as completed, failed or canceled.")
    updated_within_days: Optional[int] = Field(default=None, ge=0, le=3650, description="Only tasks whose last activity is within this many days. 'The past two weeks' is 14.")
    not_updated_for_days: Optional[int] = Field(default=None, ge=0, le=3650, description="Only tasks whose last activity is at least this many days ago.")
    archived: Literal["no", "yes", "any"] = Field(default="no", description="'no' lists the main list, 'yes' only archived tasks, 'any' both.")
    source: Optional[str] = Field(default=None, max_length=40, description="Where the task came from: direct, conversation, todo, meeting or scheduled.")
    has_documents: Optional[bool] = Field(default=None, description="True keeps tasks that produced documents; False keeps tasks that produced none.")
    no_outstanding_work: bool = Field(default=False, description="True keeps only tasks with nothing running, no open checklist item and no scheduled follow-up check. Use it before archiving.")
    read_task_id: Optional[str] = Field(default=None, max_length=80, description="Instead of listing, return the full request and result of the latest turns of this one task, so you can rebuild a combined request from several tasks.")
    limit: int = Field(default=25, ge=1, le=MAX_ROWS_PER_CALL, description=f"How many tasks to return, at most {MAX_ROWS_PER_CALL}.")
    offset: int = Field(default=0, ge=0, description="How many matching tasks to skip, to read the next page.")


class ManageAgentTasksInput(BaseModel):
    """What to do to which Agent Tasks."""

    model_config = ConfigDict(extra="forbid")

    action: Literal["stop", "archive", "unarchive", "delete"] = Field(description="stop cancels running work, archive hides a finished task, unarchive brings it back, delete removes it for good.")
    task_ids: List[str] = Field(min_length=1, max_length=MAX_TASKS_PER_CALL, description=f"Ids returned by find_agent_tasks, at most {MAX_TASKS_PER_CALL}.")
    reason: Optional[str] = Field(default=None, max_length=300, description="One plain sentence on why. For delete it is shown to the user on the approval card.")


def _json(payload: Dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, default=str)


def create_agent_task_management_tools(
    *,
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
    submission_service: Any,
    knowledge_service: Any = None,
) -> List[StructuredTool]:
    """Create the turn-bound find and manage tools. ``knowledge_service`` is read from the application when not given."""

    def environment() -> ManagementEnvironment:
        context = get_current_agent_context() or {}
        service = knowledge_service
        if service is None:
            from api.dependencies import get_sqlite_knowledge_service

            service = get_sqlite_knowledge_service()
        own_task = agent_task_id or context.get("agent_task_id")
        return ManagementEnvironment(
            knowledge_service=service,
            canceler=resolve_canceler(submission_service),
            current_root_id=root_task_id or context.get("root_task_id") or own_task,
            current_agent_task_id=own_task,
        )

    async def find_agent_tasks(
        text: Optional[str] = None,
        status: Optional[str] = None,
        updated_within_days: Optional[int] = None,
        not_updated_for_days: Optional[int] = None,
        archived: str = "no",
        source: Optional[str] = None,
        has_documents: Optional[bool] = None,
        no_outstanding_work: bool = False,
        read_task_id: Optional[str] = None,
        limit: int = 25,
        offset: int = 0,
    ) -> str:
        try:
            env = environment()
            if read_task_id and read_task_id.strip():
                detail = await chain_detail(env.knowledge_service, read_task_id.strip())
                if detail is None:
                    return _json({"success": False, "error": "No Agent Task has this id."})
                return _json({"success": True, "task_id": read_task_id.strip(), "is_current_chain": detail["chain_root_id"] == env.current_root_id, **detail})
            filters = build_filters(
                updated_within_days=updated_within_days,
                not_updated_for_days=not_updated_for_days,
                status=(status or "").strip().lower() or None,
                source=(source or "").strip().lower() or None,
                has_documents=has_documents,
            )
            found = await find_task_rows(
                env.knowledge_service,
                filters=filters,
                archived=archived,
                text=text,
                no_outstanding_work_only=no_outstanding_work,
                current_root_id=env.current_root_id,
            )
        except ValueError as exc:
            return _json({"success": False, "error": str(exc)})
        except Exception as exc:
            logger.warning("find_agent_tasks failed: %s", exc, exc_info=True)
            return _json({"success": False, "error": f"The task list could not be read: {exc}. Do not guess; tell the user it could not be checked."})
        rows = found["rows"]
        page = rows[offset : offset + limit]
        return _json(
            {
                "success": True,
                "total_matching": len(rows),
                "returned": len(page),
                "offset": offset,
                "more_after_this_page": offset + len(page) < len(rows),
                "scan_truncated": found["scan_truncated"],
                "tasks": page,
                "note": (
                    "Only the newest 500 tasks that match the dates, status and source were read, so older matches may exist. Narrow the dates and search again before treating this as everything."
                    if found["scan_truncated"]
                    else "This is every task that matches."
                ),
            }
        )

    async def manage_agent_tasks(action: str, task_ids: List[str], reason: Optional[str] = None) -> str:
        try:
            result = await manage_tasks(environment(), action=action, task_ids=task_ids, reason=reason)
        except Exception as exc:
            logger.warning("manage_agent_tasks %s failed: %s", action, exc, exc_info=True)
            return _json({"success": False, "error": f"The {action} could not be carried out: {exc}. Check with find_agent_tasks what changed before saying anything about it."})
        return _json(result)

    find_tool = StructuredTool.from_function(
        coroutine=find_agent_tasks,
        name=FIND_TOOL_NAME,
        description=(
            "List the user's other Agent Tasks (each is one chain with its follow-ups), newest first, or read one in full. "
            "Use it before manage_agent_tasks, and whenever the user asks to find, review, clean up, archive, delete or combine tasks. "
            "Each row has an id, title, request, result preview, status, last activity, whether it is archived, documents, follow-up turns, open and total checklist items, a scheduled follow-up check if any, is_current_chain, and no_outstanding_work. "
            "Treat a task as having outstanding work when it is active, has an open checklist item, or has a scheduled follow-up check, whatever its result preview says. "
            "Judge 'sample', 'test' or 'finished' from the request and result, not the title alone, and say which tasks you chose and why. "
            "To combine tasks, read each one with read_task_id, then start one new task with start_separate_agent_task whose prompt carries the combined request."
        ),
        args_schema=FindAgentTasksInput,
    )
    manage_tool = StructuredTool.from_function(
        coroutine=manage_agent_tasks,
        name=MANAGE_TOOL_NAME,
        description=(
            f"Stop, archive, unarchive or delete other Agent Tasks by id, at most {MAX_TASKS_PER_CALL} per call. "
            "List first with find_agent_tasks and pass only ids it returned. "
            "stop cancels running work and any scheduled follow-up check. archive hides a finished task and is refused while it is running, so stop it first. "
            "delete removes the whole chain, every follow-up turn and its results, for good, and asks the user once on a card listing the tasks unless this task's Auto-approve switch is on. "
            "When unsure whether a task is disposable, archive it instead of deleting it. "
            "Your own task is never touched. The result has one outcome per id (done, unchanged, refused, not_found or failed): tell the user exactly which tasks changed and which did not, and why, and never describe a refused or failed task as done."
        ),
        args_schema=ManageAgentTasksInput,
    )
    return [find_tool, manage_tool]


__all__ = ["ACTIONS", "FIND_TOOL_NAME", "MANAGE_TOOL_NAME", "create_agent_task_management_tools"]
