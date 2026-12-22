"""The next scheduled follow-up check of each task on the Pensieve map."""

from datetime import datetime, timezone
from typing import Any, Dict, Optional, Sequence

_CHUNK_SIZE = 400


def _utc_iso(value: Any) -> Optional[str]:
    """A stored due time as a UTC ISO timestamp ending in Z, or None when it cannot be read."""
    try:
        parsed = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_next_follow_ups(conn: Any, entity_ids: Sequence[str]) -> Dict[str, str]:
    """Map each task item to the due time of its soonest still-scheduled follow-up check, as a UTC ISO timestamp.

    A follow-up belongs to the task chain's root, and each task item on the map is a chain root, so the item and the follow-up are joined through the task's root id. Items with no scheduled follow-up are absent from the result.
    """
    ids = list(entity_ids)
    soonest: Dict[str, str] = {}
    for start in range(0, len(ids), _CHUNK_SIZE):
        chunk = ids[start:start + _CHUNK_SIZE]
        placeholders = ",".join("?" for _ in chunk)
        rows = conn.execute(
            "SELECT e.id AS entity_id, f.due_at AS due_at FROM graph_entities e "
            "JOIN agent_tasks t ON e.source_table = 'agent_tasks' AND t.id = e.source_record_id "
            "JOIN agent_task_follow_ups f ON f.status = 'scheduled' AND f.root_task_id = COALESCE(NULLIF(t.root_task_id, ''), t.id) "
            f"WHERE e.id IN ({placeholders})",
            chunk,
        ).fetchall()
        for row in rows:
            due = _utc_iso(row["due_at"])
            if due is not None and (row["entity_id"] not in soonest or due < soonest[row["entity_id"]]):
                soonest[row["entity_id"]] = due
    return soonest


def follow_up_field(entity: Dict[str, Any]) -> Dict[str, str]:
    """The follow-up due time of a linked entity as a link field, or nothing when it has none, so most links stay as small as before."""
    due = entity.get("next_follow_up_at")
    return {"next_follow_up_at": due} if due else {}
