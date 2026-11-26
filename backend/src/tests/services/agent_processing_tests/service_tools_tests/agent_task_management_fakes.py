"""In-memory stand-ins for the services the Agent Task management tools use."""

from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

ACTIVE = "processing"


def make_task(task_id: str, *, root: Optional[str] = None, status: str = "completed", title: Optional[str] = None, prompt: str = "do the thing", sequence: int = 0, result: str = "done") -> SimpleNamespace:
    return SimpleNamespace(
        id=task_id,
        root_task_id=root,
        status=status,
        title=title,
        original_prompt=prompt,
        chain_sequence_number=sequence,
        result_data={"message": result},
    )


class FakeAgentTaskService:
    """Chains are keyed by root id; a task whose root_task_id is None is its own root."""

    def __init__(self, tasks: List[SimpleNamespace], archived: Optional[set] = None) -> None:
        self.tasks: Dict[str, SimpleNamespace] = {task.id: task for task in tasks}
        self.archived = set(archived or ())
        self.deleted: List[Dict[str, Any]] = []
        self.list_calls: List[Dict[str, Any]] = []
        self.archive_calls: List[str] = []

    def _root_of(self, task: SimpleNamespace) -> str:
        return task.root_task_id or task.id

    def chain_members(self, root_id: str) -> List[SimpleNamespace]:
        members = [task for task in self.tasks.values() if self._root_of(task) == root_id]
        return sorted(members, key=lambda task: task.chain_sequence_number)

    async def get_agent_task(self, task_id: str):
        return self.tasks.get(task_id)

    async def get_agent_task_chain(self, root_id: str):
        return self.chain_members(root_id)

    async def list_recent_agent_task_summaries(self, limit=50, offset=0, status_filter=None, archived=None, filters=None):
        self.list_calls.append({"limit": limit, "archived": archived, "filters": filters})
        summaries = []
        for task in self.tasks.values():
            if self._root_of(task) != task.id:
                continue
            is_archived = task.id in self.archived
            if archived is not None and archived != is_archived:
                continue
            members = self.chain_members(task.id)
            summaries.append(
                {
                    "id": task.id,
                    "original_prompt": task.original_prompt,
                    "title": task.title,
                    "result_preview": task.result_data.get("message"),
                    "timestamp": datetime(2026, 11, 20, tzinfo=timezone.utc),
                    "status": members[-1].status,
                    "file_count": 0,
                    "app_name": None,
                    "follow_up_count": len(members) - 1,
                    "origin_type": None,
                    "origin_id": None,
                    "archived_at": "2026-11-21" if is_archived else None,
                    "result_data": {},
                }
            )
        return summaries[:limit]

    async def archive_agent_task_chain(self, task_id: str) -> str:
        self.archive_calls.append(task_id)
        task = self.tasks.get(task_id)
        if task is None:
            return "not_found"
        root = self._root_of(task)
        if any(member.status == ACTIVE for member in self.chain_members(root)):
            return "active"
        self.archived.add(root)
        return "ok"

    async def unarchive_agent_task_chain(self, task_id: str) -> str:
        task = self.tasks.get(task_id)
        if task is None:
            return "not_found"
        self.archived.discard(self._root_of(task))
        return "ok"

    async def delete_agent_task(self, agent_task_id: str, cascade: bool = True) -> bool:
        task = self.tasks.get(agent_task_id)
        if task is None:
            return False
        self.deleted.append({"id": agent_task_id, "cascade": cascade})
        root = self._root_of(task)
        for member in self.chain_members(root):
            self.tasks.pop(member.id, None)
        return True


class FakeChecklists:
    def __init__(self, counts: Optional[Dict[str, Dict[str, int]]] = None) -> None:
        self.counts = counts or {}

    async def counts_for_roots(self, roots):
        return {root: self.counts[root] for root in roots if root in self.counts}


class FakeFollowUps:
    def __init__(self, due: Optional[Dict[str, str]] = None) -> None:
        self.due = dict(due or {})
        self.canceled: List[Dict[str, str]] = []

    async def earliest_pending_due_by_root(self, roots):
        return {root: self.due[root] for root in roots if root in self.due}

    async def cancel_pending_for_root(self, root_id, reason=""):
        self.canceled.append({"root": root_id, "reason": reason})
        return 1 if self.due.pop(root_id, None) else 0


class FakeCanceler:
    """Cancels every active task in the chain, the way the real submission service does."""

    def __init__(self, service: FakeAgentTaskService) -> None:
        self.service = service
        self.calls: List[Dict[str, str]] = []

    async def cancel_agent_task_durably(self, agent_task_id: str, reason: str):
        self.calls.append({"id": agent_task_id, "reason": reason})
        canceled = []
        for member in self.service.chain_members(agent_task_id):
            if member.status == ACTIVE:
                member.status = "canceled"
                canceled.append(member.id)
        return {"root_task_id": agent_task_id, "canceled_task_ids": canceled}


def make_knowledge(tasks: List[SimpleNamespace], *, archived=None, checklist=None, due=None) -> SimpleNamespace:
    return SimpleNamespace(
        agent_task_service=FakeAgentTaskService(tasks, archived),
        agent_checklist_repository=FakeChecklists(checklist),
        agent_task_follow_up_repository=FakeFollowUps(due),
    )
