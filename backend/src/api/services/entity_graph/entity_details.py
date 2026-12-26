"""Everything stored about one graph entity, resolved from the entity row, its source record, its attributes, and the task that owns it.

Fields appear only when a value is present, so the same call serves a task, a checklist item, a to-do, and an entity type that did not exist when this was written.
"""

from __future__ import annotations

import asyncio
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)

from .entity_details_record import aliases_of, editable_fields, fact_value_label, record_block, record_facts
from .entity_details_links import reference_links
from .entity_details_result import latest_task_result

TEXT_CLIP_CHARS = 600
MAX_ATTRIBUTES = 50
_IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

# column, label, kind. Only these columns are read for a known source table, so a large column can never be pulled in by accident.
_SOURCE_FIELDS: Dict[str, List[tuple]] = {
    "agent_tasks": [
        ("timestamp", "Started", "datetime"),
        ("last_turn_timestamp", "Last activity", "datetime"),
        ("turn_count", "Turns", "number"),
        ("follow_up_count", "Follow-ups", "number"),
        ("latest_status", "Status", "text"),
        ("origin_type", "Started from", "text"),
        ("archived_at", "Archived", "datetime"),
        ("user_rating", "Your rating", "number"),
    ],
    "agent_checklist_items": [
        ("created_at", "Created", "datetime"),
        ("updated_at", "Last updated", "datetime"),
        ("status", "Status", "text"),
        ("required", "Required", "boolean"),
        ("waiting_on", "Waiting on", "text"),
        ("recheck_at", "Recheck at", "datetime"),
        ("origin", "Added by", "text"),
        ("done_basis", "How it was finished", "text"),
        ("archived_at", "Archived", "datetime"),
    ],
    "todo_items": [
        ("created_at", "Created", "datetime"),
        ("updated_at", "Last updated", "datetime"),
        ("completed_at", "Completed", "date"),
        ("due_at", "Due", "date"),
        ("status", "Status", "text"),
        ("priority", "Priority", "text"),
        ("responsibility", "Responsibility", "text"),
    ],
    "conversations": [
        ("created_at", "Created", "datetime"),
        ("updated_at", "Last updated", "datetime"),
        ("message_count", "Messages", "number"),
        ("is_active", "Active", "boolean"),
    ],
}

# For a source table with no entry above, only columns with these names are read, and only if the table has them.
_GENERIC_TIME_FIELDS = (
    ("created_at", "Created"),
    ("updated_at", "Last updated"),
    ("timestamp", "Recorded"),
    ("started_at", "Started"),
    ("ended_at", "Ended"),
    ("completed_at", "Completed"),
    ("due_at", "Due"),
)

# Attribute keys that mirror a work-state number, which is already listed as a field.
_MIRRORED_ATTRIBUTE_KEYS = frozenset({"priority", "severity", "effort", "due_at", "due"})
_TASK_FINISHED_STATUSES = frozenset({"completed", "done", "failed", "canceled", "archived"})


def _iso_utc(value: Any) -> Optional[str]:
    """An ISO 8601 UTC string for a stored timestamp, or None when it is empty or not a timestamp."""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clip(value: Any) -> str:
    text = " ".join(str(value).split())
    return text if len(text) <= TEXT_CLIP_CHARS else text[: TEXT_CLIP_CHARS - 1].rstrip() + "…"


def _field(key: str, label: str, value: Any, kind: str) -> Optional[Dict[str, Any]]:
    """One display field, or None when the value is empty or does not fit its kind."""
    if value is None or value == "":
        return None
    if kind == "datetime":
        value = _iso_utc(value)
        if value is None:
            return None
    elif kind == "date":
        value = _iso_utc(value)
        if value is None:
            return None
        value = value[:10]
    elif kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
    elif kind == "boolean":
        value = bool(value)
    else:
        value = _clip(value)
        if not value:
            return None
    return {"key": key, "label": label, "value": value, "kind": kind}


def _table_columns(conn: Any, table: str) -> List[str]:
    """Column names of a table, empty when the table name is unsafe or the table does not exist."""
    if not _IDENTIFIER_PATTERN.match(table):
        return []
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)).fetchone()
    if not exists:
        return []
    return [str(row["name"]) for row in conn.execute(f'PRAGMA table_info("{table}")').fetchall()]


def _source_fields(conn: Any, table: str, record_id: str) -> List[Dict[str, Any]]:
    columns = _table_columns(conn, table)
    if "id" not in columns:
        return []
    wanted = _SOURCE_FIELDS.get(table)
    if wanted is None:
        wanted = [(name, label, "datetime") for name, label in _GENERIC_TIME_FIELDS]
    present = [(name, label, kind) for name, label, kind in wanted if name in columns]
    if not present:
        return []
    select_list = ", ".join(f'"{name}"' for name, _label, _kind in present)
    row = conn.execute(f'SELECT {select_list} FROM "{table}" WHERE "id" = ?', (record_id,)).fetchone()
    if row is None:
        return []
    fields: List[Dict[str, Any]] = []
    for name, label, kind in present:
        item = _field(name, label, fact_value_label(table, name, row[name]), kind)
        if item:
            fields.append(item)
    return fields


def _attribute_value(row: Any) -> Any:
    value_type = row["value_type"]
    if value_type in ("text", "enum", "entity_ref"):
        return _clip(row["text_value"]) if row["text_value"] else None
    if value_type == "number":
        return row["num_value"]
    if value_type == "date":
        return _iso_utc(row["date_value"]) or (_clip(row["date_value"]) if row["date_value"] else None)
    if value_type == "boolean":
        return bool(row["bool_value"]) if row["bool_value"] is not None else None
    return _clip(row["json_value"]) if row["json_value"] else None


def _attributes(conn: Any, entity_id: str, entity_type: str) -> List[Dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT a.attr_key, a.value_type, a.text_value, a.num_value, a.date_value, a.bool_value, a.json_value,
               (SELECT d.label FROM attribute_definitions d
                WHERE d.key = a.attr_key AND (d.entity_type = ? OR d.entity_type IS NULL)
                ORDER BY d.entity_type IS NULL ASC LIMIT 1) AS label
        FROM entity_attributes a
        WHERE a.entity_id = ? AND a.state = 'active'
        ORDER BY a.attr_key ASC
        LIMIT ?
        """,
        (entity_type, entity_id, MAX_ATTRIBUTES),
    ).fetchall()
    attributes: List[Dict[str, Any]] = []
    for row in rows:
        key = str(row["attr_key"])
        if key in _MIRRORED_ATTRIBUTE_KEYS:
            continue
        value = _attribute_value(row)
        if value is None or value == "":
            continue
        label = row["label"] or key.replace("_", " ").strip().capitalize()
        attributes.append({"key": key, "label": str(label), "value": value, "value_type": str(row["value_type"])})
    return attributes


def _owner_task(conn: Any, entity: Any, owner_session_id: Optional[str]) -> Optional[Dict[str, Any]]:
    if not owner_session_id:
        return None
    if entity["source_table"] == "agent_tasks" and entity["source_record_id"] == owner_session_id:
        return None
    task = conn.execute(
        """
        SELECT id,
               COALESCE(NULLIF(title, ''), NULLIF(original_prompt, '')) AS title,
               COALESCE(NULLIF(latest_status, ''), status) AS status,
               COALESCE(created_at, timestamp) AS created_at,
               last_turn_timestamp, archived_at
        FROM agent_tasks WHERE id = ?
        """,
        (owner_session_id,),
    ).fetchone()
    if task is None:
        return None
    task_entity = conn.execute(
        "SELECT id FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id = ? AND status = 'active' LIMIT 1",
        (owner_session_id,),
    ).fetchone()
    status = str(task["status"] or "")
    return {
        "id": str(task["id"]),
        "entity_id": str(task_entity["id"]) if task_entity else None,
        "title": _clip(task["title"] or "Untitled task"),
        "status": status,
        "is_open": task["archived_at"] is None and status not in _TASK_FINISHED_STATUSES,
        "created_at": _iso_utc(task["created_at"]),
        "last_activity_at": _iso_utc(task["last_turn_timestamp"]) or _iso_utc(task["created_at"]),
        "archived": task["archived_at"] is not None,
    }


def _entity_details_sync(db_path: str, entity_id: str) -> Optional[Dict[str, Any]]:
    with get_sync_connection(db_path) as conn:
        entity = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
        if entity is None:
            return None
        fields: List[Dict[str, Any]] = []
        if entity["source_table"] and entity["source_record_id"]:
            fields.extend(_source_fields(conn, str(entity["source_table"]), str(entity["source_record_id"])))
        taken = {item["label"] for item in fields}
        for key, label, value in (
            ("created_at", "Added to the graph", entity["created_at"]),
            ("last_synced_at", "Last synced", entity["last_synced_at"]),
        ):
            if label == "Added to the graph" and taken & {"Created", "Started"}:
                continue
            item = _field(key, label, value, "datetime")
            if item:
                fields.append(item)
        state = conn.execute(
            "SELECT work_state, priority_num, severity_num, effort_num, due_at, owner_session_id FROM entity_work_state WHERE entity_id = ?",
            (entity_id,),
        ).fetchone()
        owner_session_id = None
        if state is not None:
            owner_session_id = state["owner_session_id"]
            for key, label, value, kind in (
                ("priority_num", "Priority", state["priority_num"], "number"),
                ("severity_num", "Severity", state["severity_num"], "number"),
                ("effort_num", "Effort", state["effort_num"], "number"),
                ("due_at", "Due", state["due_at"], "datetime"),
            ):
                if label in {item["label"] for item in fields}:
                    continue
                item = _field(key, label, value, kind)
                if item:
                    fields.append(item)
        fields.extend(record_facts(entity))
        latest_result = None
        if entity["source_table"] == "agent_tasks" and entity["source_record_id"]:
            latest_result = latest_task_result(conn, str(entity["source_record_id"]))
        return {
            "entity_id": str(entity["id"]),
            "entity_type": str(entity["entity_type"]),
            "display_name": str(entity["display_name"]),
            "fields": fields,
            "attributes": _attributes(conn, entity_id, str(entity["entity_type"])),
            "owner_task": _owner_task(conn, entity, owner_session_id),
            "record": record_block(conn, entity),
            "editable_fields": editable_fields(conn, entity),
            "aliases": aliases_of(conn, entity),
            "latest_result": latest_result,
            "reference_links": reference_links(conn, entity_id),
        }


async def get_entity_details(db_path: str, entity_id: str) -> Optional[Dict[str, Any]]:
    """The details of one entity, or None when it does not exist."""
    return await asyncio.to_thread(_entity_details_sync, db_path, entity_id)
