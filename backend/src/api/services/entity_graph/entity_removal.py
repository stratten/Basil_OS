"""Soft removal of graph-only entities from Pensieve, their restoration, the impact summary shown before any destructive action, and edits to a graph-only entity.

A removed entity keeps its row, links, aliases, and attributes with `status = 'archived'` and the metadata flag `removed_by_user`. Every view, search, sweep, and agent context query reads only active entities, and `upsert_entity_locked` never changes `status`, so a sync or an agent that resolves the same canonical key lands on the hidden row instead of making a visible copy.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    normalize_alias,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    _record_event_locked,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)

from .service import SOURCE_TABLE_BY_ENTITY_TYPE

REMOVED_FLAG = "removed_by_user"
REMOVED_AT_KEY = "removed_at"
MAX_REMOVED_LISTED = 500
MAX_DISPLAY_NAME_CHARS = 240
MAX_SUMMARY_CHARS = 1000
MAX_ALIAS_CHARS = 240
NAME_OWNED_BY_RECORD_TYPES = frozenset({"contact"})
READ_ONLY_TYPES = frozenset({"external_record"})

AGENT_MAY_READD_TEXT = "The agent may add this item again if it still thinks the work matters. To keep that from happening, archive it or have the agent mark it done instead."


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _meta(row: Any) -> Dict[str, Any]:
    try:
        parsed = json.loads(row["metadata_json"] or "{}")
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _plural(count: int, singular: str, plural: str) -> str:
    return f"{count} {singular if count == 1 else plural}"


def _live_links(conn: Any, entity_id: str) -> int:
    """Links the owner can see: active or suggested, to an entity that is itself active."""
    row = conn.execute(
        """
        SELECT COUNT(*) FROM graph_edges e
        JOIN graph_entities other ON other.id = CASE WHEN e.from_entity_id = ? THEN e.to_entity_id ELSE e.from_entity_id END
        WHERE (e.from_entity_id = ? OR e.to_entity_id = ?) AND e.state IN ('active', 'suggested') AND other.status = 'active'
        """,
        (entity_id, entity_id, entity_id),
    ).fetchone()
    return int(row[0] or 0)


def _is_removed(row: Any) -> bool:
    return row["status"] == "archived" and bool(_meta(row).get(REMOVED_FLAG))


def _remove_sync(db_path: str, entity_id: str) -> Optional[Dict[str, Any]]:
    with get_sync_connection(db_path) as conn:
        row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
        if row is None:
            return None
        if row["source_table"]:
            raise EntityGraphError("This item mirrors a record, so hiding only its graph node would bring it straight back. Delete the record instead.")
        if row["status"] == "merged":
            raise EntityGraphError("This item was merged into another one. Remove that one instead.")
        links = _live_links(conn, entity_id)
        if not _is_removed(row):
            meta = _meta(row)
            meta[REMOVED_FLAG] = True
            meta[REMOVED_AT_KEY] = _utc_now()
            conn.execute(
                "UPDATE graph_entities SET status = 'archived', metadata_json = ?, last_actor = 'user', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (json.dumps(meta, default=str), entity_id),
            )
            _record_event_locked(
                conn,
                event_kind="entity_removed",
                target_kind="entity",
                target_id=entity_id,
                actor="user",
                payload={"entity_type": row["entity_type"], "display_name": row["display_name"], "links_hidden": links},
            )
            conn.commit()
        return {
            "removed": True,
            "entity_id": str(row["id"]),
            "entity_type": str(row["entity_type"]),
            "display_name": str(row["display_name"]),
            "links_hidden": links,
        }


def _restore_sync(db_path: str, entity_id: str) -> Optional[Dict[str, Any]]:
    with get_sync_connection(db_path) as conn:
        row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
        if row is None:
            return None
        if not _is_removed(row):
            raise EntityGraphError("This item was not removed from Pensieve.")
        meta = _meta(row)
        meta.pop(REMOVED_FLAG, None)
        meta.pop(REMOVED_AT_KEY, None)
        conn.execute(
            "UPDATE graph_entities SET status = 'active', metadata_json = ?, last_actor = 'user', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (json.dumps(meta, default=str), entity_id),
        )
        _record_event_locked(
            conn,
            event_kind="entity_restored",
            target_kind="entity",
            target_id=entity_id,
            actor="user",
            payload={"entity_type": row["entity_type"], "display_name": row["display_name"]},
        )
        conn.commit()
        return {
            "restored": True,
            "entity_id": str(row["id"]),
            "entity_type": str(row["entity_type"]),
            "display_name": str(row["display_name"]),
            "links_restored": _live_links(conn, entity_id),
        }


def _list_removed_sync(db_path: str, limit: int) -> List[Dict[str, Any]]:
    with get_sync_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, entity_type, display_name, summary,
                   CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.removed_at') END AS removed_at
            FROM graph_entities
            WHERE status = 'archived'
              AND COALESCE(CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.removed_by_user') END, 0) = 1
            ORDER BY removed_at DESC, updated_at DESC
            LIMIT ?
            """,
            (max(1, min(int(limit), MAX_REMOVED_LISTED)),),
        ).fetchall()
        return [
            {
                "entity_id": str(row["id"]),
                "entity_type": str(row["entity_type"]),
                "display_name": str(row["display_name"]),
                "summary": str(row["summary"] or ""),
                "removed_at": row["removed_at"],
            }
            for row in rows
        ]


def _checklist_counts(conn: Any, item_id: str) -> Dict[str, int]:
    refs = conn.execute("SELECT COUNT(*) FROM agent_checklist_refs WHERE item_id = ?", (item_id,)).fetchone()[0]
    events = conn.execute("SELECT COUNT(*) FROM agent_checklist_events WHERE item_id = ?", (item_id,)).fetchone()[0]
    return {"refs": int(refs or 0), "events": int(events or 0)}


def _other_task_links(conn: Any, entity_id: str) -> int:
    """Tasks other than the owner that the entity is linked to, through any link that is not its own belongs_to."""
    row = conn.execute(
        """
        SELECT COUNT(DISTINCT t.id) FROM graph_edges e
        JOIN graph_entities t ON t.id = CASE WHEN e.from_entity_id = ? THEN e.to_entity_id ELSE e.from_entity_id END
        WHERE (e.from_entity_id = ? OR e.to_entity_id = ?) AND e.state IN ('active', 'suggested')
          AND e.edge_type != 'belongs_to' AND t.entity_type = 'agent_task' AND t.status = 'active'
        """,
        (entity_id, entity_id, entity_id),
    ).fetchone()
    return int(row[0] or 0)


def _impact_sync(db_path: str, *, entity_id: Optional[str], entity_type: Optional[str], source_record_id: Optional[str]) -> Optional[Dict[str, Any]]:
    with get_sync_connection(db_path) as conn:
        entity = None
        if entity_id:
            entity = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
            if entity is None:
                return None
        elif entity_type and source_record_id:
            table = SOURCE_TABLE_BY_ENTITY_TYPE.get(entity_type)
            if table is None:
                raise EntityGraphError(f"'{entity_type}' has no record behind it.")
            entity = conn.execute(
                "SELECT * FROM graph_entities WHERE source_table = ? AND source_record_id = ?", (table, source_record_id)
            ).fetchone()
        else:
            raise EntityGraphError("An entity id, or an entity type with a record id, is required.")

        kind = str(entity["entity_type"]) if entity is not None else str(entity_type)
        record_id = str(entity["source_record_id"]) if entity is not None and entity["source_record_id"] else source_record_id
        removes_graph_node_only = entity is not None and not entity["source_table"]
        operation = "remove_from_pensieve" if removes_graph_node_only else "delete_record"
        meta = _meta(entity) if entity is not None else {}
        links = _live_links(conn, str(entity["id"])) if entity is not None else 0
        warnings: List[Dict[str, str]] = []

        if operation == "delete_record":
            if meta.get("decision_pending") and not meta.get("decision_submitted") and not meta.get("pending_agent_action"):
                warnings.append({"code": "decision_waiting", "text": "A decision on this is waiting for your answer. The decision is deleted with it."})
            if meta.get("pending_agent_action"):
                warnings.append({"code": "reply_in_flight", "text": "A reply you sent about this is still on its way to the agent."})
            if kind == "checklist_item" and record_id:
                counts = _checklist_counts(conn, record_id)
                history = [
                    _plural(count, singular, plural)
                    for count, singular, plural in ((counts["events"], "step-log entry", "step-log entries"), (counts["refs"], "reference", "references"))
                    if count
                ]
                if history:
                    verb = "is" if len(history) == 1 and counts["events"] + counts["refs"] == 1 else "are"
                    warnings.append({"code": "history_deleted", "text": f"Its {' and '.join(history)} {verb} deleted with it."})
                shared = _other_task_links(conn, str(entity["id"])) if entity is not None else 0
                if shared:
                    warnings.append({"code": "shared_with_tasks", "text": f"It is also linked to {_plural(shared, 'other task', 'other tasks')}."})
                warnings.append({"code": "agent_may_readd", "text": AGENT_MAY_READD_TEXT})
            if links:
                warnings.append({"code": "links_deleted", "text": f"{_plural(links, 'link', 'links')} in Pensieve {'is' if links == 1 else 'are'} deleted with it."})
        else:
            warnings.append({"code": "not_recreated", "text": "It will not be created again by syncing or by agents. You can restore it from Removed from Pensieve."})
            if links:
                warnings.append({"code": "links_hidden", "text": f"Its {_plural(links, 'link', 'links')} {'is' if links == 1 else 'are'} hidden with it and {'comes' if links == 1 else 'come'} back if you restore it."})

        return {
            "entity_id": str(entity["id"]) if entity is not None else None,
            "entity_type": kind,
            "display_name": str(entity["display_name"]) if entity is not None else "",
            "operation": operation,
            "links": links,
            "warnings": warnings,
        }


def _update_sync(
    db_path: str,
    entity_id: str,
    *,
    display_name: Optional[str],
    summary: Optional[str],
    add_aliases: List[str],
    remove_aliases: List[str],
) -> Optional[Dict[str, Any]]:
    with get_sync_connection(db_path) as conn:
        row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
        if row is None:
            return None
        if row["source_table"]:
            raise EntityGraphError("This item mirrors a record. Edit the record instead.")
        if row["entity_type"] in READ_ONLY_TYPES:
            raise EntityGraphError("An external record mirrors another system. Open it there to change it.")
        if row["status"] != "active":
            raise EntityGraphError("Only an item that is showing in Pensieve can be edited.")
        owned_by_record = row["entity_type"] in NAME_OWNED_BY_RECORD_TYPES
        if owned_by_record and (display_name is not None or summary is not None):
            raise EntityGraphError("A contact's name and summary come from the contact itself and would be overwritten the next time it syncs. You can still add aliases.")
        next_name = str(row["display_name"])
        if display_name is not None:
            next_name = " ".join(display_name.split())[:MAX_DISPLAY_NAME_CHARS]
            if not next_name:
                raise EntityGraphError("The name cannot be empty.")
        next_summary = str(row["summary"] or "") if summary is None else summary.strip()[:MAX_SUMMARY_CHARS]
        conn.execute(
            "UPDATE graph_entities SET display_name = ?, summary = ?, last_actor = 'user', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (next_name, next_summary, entity_id),
        )
        wanted = [next_name, *add_aliases] if display_name is not None else list(add_aliases)
        for alias in wanted:
            clean = " ".join(str(alias).split())[:MAX_ALIAS_CHARS]
            normalized = normalize_alias(clean)
            if normalized:
                conn.execute(
                    "INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin) VALUES (?, ?, ?, ?, 'user')",
                    (str(uuid.uuid4()), entity_id, clean, normalized),
                )
        for alias in remove_aliases:
            normalized = normalize_alias(str(alias))
            if normalized and normalized != normalize_alias(next_name):
                conn.execute("DELETE FROM entity_aliases WHERE entity_id = ? AND alias_normalized = ?", (entity_id, normalized))
        _record_event_locked(
            conn,
            event_kind="entity_edited",
            target_kind="entity",
            target_id=entity_id,
            actor="user",
            payload={"display_name": next_name, "aliases_added": len(add_aliases), "aliases_removed": len(remove_aliases)},
        )
        conn.commit()
        aliases = conn.execute("SELECT alias FROM entity_aliases WHERE entity_id = ? ORDER BY created_at ASC", (entity_id,)).fetchall()
        return {
            "entity_id": entity_id,
            "entity_type": str(row["entity_type"]),
            "display_name": next_name,
            "summary": next_summary,
            "aliases": [str(alias["alias"]) for alias in aliases],
        }


async def remove_entity_from_pensieve(db_path: str, entity_id: str) -> Optional[Dict[str, Any]]:
    return await asyncio.to_thread(_remove_sync, db_path, entity_id)


async def restore_entity_to_pensieve(db_path: str, entity_id: str) -> Optional[Dict[str, Any]]:
    return await asyncio.to_thread(_restore_sync, db_path, entity_id)


async def list_removed_entities(db_path: str, *, limit: int = 200) -> List[Dict[str, Any]]:
    return await asyncio.to_thread(_list_removed_sync, db_path, limit)


async def removal_impact(
    db_path: str,
    *,
    entity_id: Optional[str] = None,
    entity_type: Optional[str] = None,
    source_record_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    return await asyncio.to_thread(
        _impact_sync, db_path, entity_id=entity_id, entity_type=entity_type, source_record_id=source_record_id
    )


async def update_graph_only_entity(
    db_path: str,
    entity_id: str,
    *,
    display_name: Optional[str] = None,
    summary: Optional[str] = None,
    add_aliases: Optional[List[str]] = None,
    remove_aliases: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    return await asyncio.to_thread(
        _update_sync,
        db_path,
        entity_id,
        display_name=display_name,
        summary=summary,
        add_aliases=list(add_aliases or []),
        remove_aliases=list(remove_aliases or []),
    )
