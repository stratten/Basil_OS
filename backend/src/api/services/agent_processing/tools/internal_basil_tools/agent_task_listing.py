"""Read-only discovery of Agent Tasks for the task-management tools.

Every row describes one chain by its root, the way the sidebar does. A chain counts as having no outstanding work only when nothing in it is running or waiting, it has no open checklist item, and no scheduled follow-up check is still due, so a "clean up finished tasks" request never touches work that could still resume.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.list_filters import (
    ACTIVE_STATUSES,
    SOURCE_FILTERS,
    AgentTaskListFilters,
)

MAX_ROWS_PER_CALL = 50
# The newest chains that match the database filters are read and then narrowed by text, so this bounds the work of one call.
SCAN_LIMIT = 500
ARCHIVED_CHOICES = ("no", "yes", "any")
MAX_TITLE_CHARS = 120
MAX_REQUEST_CHARS = 200
MAX_PREVIEW_CHARS = 300
MAX_DETAIL_TURNS = 6
MAX_DETAIL_PROMPT_CHARS = 2_000
MAX_DETAIL_RESULT_CHARS = 4_000


def clip(value: Any, limit: int) -> str:
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def truncate(value: Any, limit: int) -> str:
    """The text with its line breaks kept, cut to the limit."""
    text = str(value or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def iso(moment: Any) -> Optional[str]:
    if isinstance(moment, datetime):
        return moment.isoformat()
    return str(moment) if moment else None


def build_filters(
    *,
    updated_within_days: Optional[int],
    not_updated_for_days: Optional[int],
    status: Optional[str],
    source: Optional[str],
    has_documents: Optional[bool],
    now: Optional[datetime] = None,
) -> AgentTaskListFilters:
    """The database-side filters for a find call. Raises ValueError for a value that would silently match nothing."""
    moment = now or datetime.now(timezone.utc)
    if source is not None and source not in SOURCE_FILTERS:
        raise ValueError(f"source must be one of {', '.join(SOURCE_FILTERS)}.")
    return AgentTaskListFilters(
        start_date=moment - timedelta(days=updated_within_days) if updated_within_days is not None else None,
        end_date=moment - timedelta(days=not_updated_for_days) if not_updated_for_days is not None else None,
        status=(status or None),
        source=source,
        has_documents=has_documents,
    )


def _matches_text(summary: Dict[str, Any], needle: str) -> bool:
    haystack = " ".join(str(summary.get(field) or "") for field in ("title", "original_prompt", "result_preview")).lower()
    return all(word in haystack for word in needle.split())


def outstanding_reasons(summary: Dict[str, Any], checklist: Optional[Dict[str, int]], pending_due: Optional[str]) -> List[str]:
    """Plain reasons the chain may still have work to do; an empty list means it has none."""
    reasons: List[str] = []
    status = str(summary.get("status") or "")
    if status in ACTIVE_STATUSES:
        reasons.append(f"it is still active ({status})")
    open_items = int((checklist or {}).get("open", 0))
    if open_items:
        reasons.append(f"{open_items} checklist item{'s' if open_items != 1 else ''} still open")
    if pending_due:
        reasons.append(f"a follow-up check is scheduled for {pending_due}")
    return reasons


def build_row(
    summary: Dict[str, Any],
    checklist: Optional[Dict[str, int]],
    pending_due: Optional[str],
    current_root_id: Optional[str],
) -> Dict[str, Any]:
    reasons = outstanding_reasons(summary, checklist, pending_due)
    return {
        "id": summary["id"],
        "title": clip(summary.get("title") or summary.get("original_prompt"), MAX_TITLE_CHARS),
        "request": clip(summary.get("original_prompt"), MAX_REQUEST_CHARS),
        "result_preview": clip(summary.get("result_preview"), MAX_PREVIEW_CHARS),
        "status": summary.get("status"),
        "last_activity": iso(summary.get("timestamp")),
        "archived": bool(summary.get("archived_at")),
        "documents": int(summary.get("file_count") or 0),
        "follow_up_turns": int(summary.get("follow_up_count") or 0),
        "source": summary.get("origin_type") or "direct",
        "open_checklist_items": int((checklist or {}).get("open", 0)),
        "total_checklist_items": int((checklist or {}).get("total", 0)),
        "scheduled_follow_up_due": pending_due,
        "is_current_chain": bool(current_root_id) and summary["id"] == current_root_id,
        "no_outstanding_work": not reasons,
        "outstanding_work": reasons,
    }


async def find_task_rows(
    knowledge_service: Any,
    *,
    filters: AgentTaskListFilters,
    archived: str,
    text: Optional[str],
    no_outstanding_work_only: bool,
    current_root_id: Optional[str],
) -> Dict[str, Any]:
    """Every matching chain (up to the scan limit) as rows, newest first, with how many were scanned and whether more exist."""
    archived_flag = {"yes": True, "no": False, "any": None}[archived]
    summaries = await knowledge_service.agent_task_service.list_recent_agent_task_summaries(
        limit=SCAN_LIMIT,
        offset=0,
        archived=archived_flag,
        filters=filters,
    )
    scan_truncated = len(summaries) >= SCAN_LIMIT
    needle = " ".join((text or "").lower().split())
    if needle:
        summaries = [summary for summary in summaries if _matches_text(summary, needle)]
    roots = [summary["id"] for summary in summaries]
    checklists = await _checklist_counts(knowledge_service, roots)
    pending = await _pending_follow_ups(knowledge_service, roots)
    rows = [build_row(summary, checklists.get(summary["id"]), pending.get(summary["id"]), current_root_id) for summary in summaries]
    if no_outstanding_work_only:
        rows = [row for row in rows if row["no_outstanding_work"] and not row["is_current_chain"]]
    return {"rows": rows, "scan_truncated": scan_truncated}


async def _checklist_counts(knowledge_service: Any, roots: Sequence[str]) -> Dict[str, Dict[str, int]]:
    """Open and total checklist items per chain. A failure propagates, because unknown is not "none" and no chain may be called free of outstanding work on a guess."""
    if not roots:
        return {}
    return await knowledge_service.agent_checklist_repository.counts_for_roots(list(roots))


async def _pending_follow_ups(knowledge_service: Any, roots: Sequence[str]) -> Dict[str, str]:
    """The soonest scheduled follow-up per chain. A failure propagates for the same reason."""
    if not roots:
        return {}
    return await knowledge_service.agent_task_follow_up_repository.earliest_pending_due_by_root(list(roots))


async def chain_detail(knowledge_service: Any, task_id: str) -> Optional[Dict[str, Any]]:
    """The request and result of each of the latest turns of one chain, so an agent can rebuild a combined request from them."""
    from api.routes.agent_tasks.utils import extract_result_data

    task = await knowledge_service.agent_task_service.get_agent_task(task_id)
    if task is None:
        return None
    root_id = getattr(task, "root_task_id", None) or task.id
    chain = await knowledge_service.agent_task_service.get_agent_task_chain(root_id)
    turns = []
    for turn in list(chain)[-MAX_DETAIL_TURNS:]:
        result_message, _files, _paths, error_message, _timeline = extract_result_data(turn)
        turns.append(
            {
                "id": turn.id,
                "status": getattr(turn, "status", None),
                "request": truncate(getattr(turn, "original_prompt", ""), MAX_DETAIL_PROMPT_CHARS),
                "result": truncate(result_message, MAX_DETAIL_RESULT_CHARS),
                "error": truncate(error_message, MAX_PREVIEW_CHARS) or None,
            }
        )
    return {"chain_root_id": root_id, "total_turns": len(chain), "turns_shown": len(turns), "turns": turns}
