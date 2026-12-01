"""Read-only view of recent agent tasks for resolving references and for recaps."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, Optional

logger = logging.getLogger(__name__)

TERMINAL_STATUSES = frozenset({"completed", "failed", "canceled"})
ATTENTION_STATUSES = frozenset({"awaiting_user_input", "needs_clarification"})
MAX_RESULT_CHARACTERS = 12000


@dataclass(frozen=True)
class TaskSummary:
    task_id: str
    title: str
    status: str
    request: str
    origin: str  # "voice" or "other"

    def as_prompt_item(self) -> dict:
        return {"task_id": self.task_id, "title": self.title, "status": self.status, "request": self.request, "origin": self.origin}


def task_title(task: Any) -> str:
    title = (getattr(task, "title", None) or "").strip()
    if title:
        return title[:120]
    request = (getattr(task, "transcribed_prompt", None) or getattr(task, "original_prompt", None) or "").strip()
    return (request[:80] or "an untitled task")


def task_request(task: Any) -> str:
    return ((getattr(task, "transcribed_prompt", None) or getattr(task, "original_prompt", None) or "").strip())[:160]


def task_outcome(task: Any) -> str:
    """How the agent's own outcome check scored a finished task: success, partial or failure, or an empty string when it was not scored. A task scored partial is stored with a failed status, so the status alone cannot tell a failure from a result that is simply incomplete."""
    data = getattr(task, "result_data", None)
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except ValueError:
            return ""
    finalizer = data.get("finalizer_result") if isinstance(data, dict) else None
    outcome = finalizer.get("outcome") if isinstance(finalizer, dict) else None
    return outcome.strip().lower() if isinstance(outcome, str) else ""


def bounded_result_text(task: Any, limit: int = MAX_RESULT_CHARACTERS) -> str:
    """The stored result as text, cut to `limit` characters. Callers that hand it to a model pass that model's own budget."""
    from api.routes.agent_tasks.utils import extract_result_data

    result_message, _files, _reference_paths, _error_message, _timeline = extract_result_data(task)
    if not isinstance(result_message, str):
        return ""
    return result_message.strip()[:limit]


def result_file_names(task: Any) -> list[str]:
    """The names of the files a task produced, so a recap can say what was made and not only that the task ended."""
    from api.routes.agent_tasks.utils import extract_result_data

    _message, files, _reference_paths, _error_message, _timeline = extract_result_data(task)
    return [str(entry.get("name") or entry.get("path") or "") for entry in files if isinstance(entry, dict) and (entry.get("name") or entry.get("path"))]


class TaskDirectory:
    def __init__(self, knowledge_service: Any) -> None:
        self._knowledge = knowledge_service
        self._voice_task_ids: set[str] = set()

    def mark_voice_task(self, task_id: str) -> None:
        self._voice_task_ids.add(task_id)

    def is_voice_task(self, task_id: str) -> bool:
        return task_id in self._voice_task_ids

    def summarize(self, task: Any) -> TaskSummary:
        task_id = str(task.id)
        return TaskSummary(
            task_id=task_id,
            title=task_title(task),
            status=str(getattr(task, "status", "") or "").lower(),
            request=task_request(task),
            origin="voice" if task_id in self._voice_task_ids else "other",
        )

    async def recent(self, limit: int = 10) -> list[TaskSummary]:
        """The newest unarchived tasks, read through the lightweight summary query. Loading whole task records here took about 16 seconds on a large database, which starved every classification of its context."""
        pool = await self.candidate_pool(limit)
        return [
            TaskSummary(
                task_id=item["id"],
                title=item["title"] or "an untitled task",
                status=item["status"],
                request=item["request"][:160],
                origin="voice" if item["id"] in self._voice_task_ids else "other",
            )
            for item in pool
        ]

    async def candidate_pool(self, limit: int = 80) -> list[dict]:
        """Recent unarchived tasks with their last activity time, for resolving a vague reference. An unreadable list is an empty pool."""
        try:
            rows = await self._knowledge.agent_task_service.list_recent_agent_task_summaries(limit=limit, offset=0, archived=False)
        except Exception:
            logger.warning("Voice Mode could not list tasks to resolve a reference", exc_info=True)
            return []
        return [
            {
                "id": str(row["id"]),
                "title": str(row.get("title") or row.get("original_prompt") or "")[:120],
                "request": str(row.get("original_prompt") or "")[:300],
                "preview": str(row.get("result_preview") or "")[:300],
                "status": str(row.get("status") or "").lower(),
                "when": row.get("timestamp"),
            }
            for row in rows
            if isinstance(row, dict) and row.get("id")
        ]

    async def approval_record(self, approval_id: str) -> Optional[dict]:
        """The stored approval, or None when it has no stored row (some approvals are held only in memory) or cannot be read."""
        repository = getattr(self._knowledge, "execution_approval_repository", None)
        if repository is None:
            return None
        try:
            row = await repository.get_approval(approval_id)
        except Exception:
            logger.warning("Voice Mode could not read an approval's record", exc_info=True)
            return None
        return row if isinstance(row, dict) else None

    async def approval_status(self, approval_id: str) -> Optional[str]:
        """The stored status of an approval, or None when it has no stored row or cannot be read."""
        row = await self.approval_record(approval_id)
        return str(row.get("status")) if row and row.get("status") else None

    async def get(self, task_id: str) -> Optional[Any]:
        try:
            return await self._knowledge.get_agent_task(task_id)
        except Exception:
            logger.warning("Voice Mode could not load task %s", task_id, exc_info=True)
            return None
