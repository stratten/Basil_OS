"""The record behind a graph entity and the fields the owner may edit on it.

The details endpoint lists what is editable and its current full value. The edit itself goes to the endpoint of the record's own domain, the same one its main UI uses, so validation, revision checks, and history stay in one place.
"""

from __future__ import annotations

import json
import logging
import sqlite3
from typing import Any, Dict, List, Optional, Tuple

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_records import (
    MAX_DETAIL_CHARS,
    MAX_ITEM_NOTE_CHARS,
    MAX_TITLE_CHARS,
    MAX_WAITING_ON_CHARS,
)

from .entity_removal import MAX_DISPLAY_NAME_CHARS, MAX_SUMMARY_CHARS, NAME_OWNED_BY_RECORD_TYPES, READ_ONLY_TYPES, REMOVED_FLAG

logger = logging.getLogger(__name__)

TODO_TITLE_MAX_CHARS = 240
TODO_DESCRIPTION_MAX_CHARS = 12000


def _options(*pairs: Tuple[str, str]) -> List[Dict[str, str]]:
    return [{"value": value, "label": label} for value, label in pairs]


CHECKLIST_STATUS_OPTIONS = _options(
    ("pending", "To do"),
    ("in_progress", "In progress"),
    ("waiting_user", "Needs your input"),
    ("waiting_external", "Waiting on someone else"),
    ("done", "Done"),
    ("dropped", "Dropped"),
)
TODO_PRIORITY_OPTIONS = _options(("low", "Low"), ("normal", "Normal"), ("high", "High"))
TODO_RESPONSIBILITY_OPTIONS = _options(("user", "You"), ("agent", "Agent"), ("shared", "Shared"), ("unspecified", "Unspecified"))
TODO_STATUS_OPTIONS = _options(
    ("candidate", "Candidate"),
    ("open", "Open"),
    ("in_progress", "In progress"),
    ("ready_for_review", "Ready for review"),
    ("completed", "Completed"),
    ("dismissed", "Dismissed"),
    ("canceled", "Canceled"),
)
CHECKLIST_ORIGIN_LABELS = {"agent": "Basil", "user": "You", "carried": "Carried"}
CHECKLIST_DONE_BASIS_LABELS = {"inferred": "Marked done by Basil from what it could see"}

# The words each record's own screen uses for a stored value, keyed by table and column, so a fact reads the same in Pensieve as it does there. `web-components/shared/graph/recordFacts.ts` holds the same table, and a Python test and a TypeScript test assert the same literal values.
FACT_VALUE_LABELS: Dict[Tuple[str, str], Dict[str, str]] = {
    ("agent_checklist_items", "status"): {option["value"]: option["label"] for option in CHECKLIST_STATUS_OPTIONS},
    ("agent_checklist_items", "origin"): CHECKLIST_ORIGIN_LABELS,
    ("agent_checklist_items", "done_basis"): CHECKLIST_DONE_BASIS_LABELS,
    ("todo_items", "status"): {option["value"]: option["label"] for option in TODO_STATUS_OPTIONS},
    ("todo_items", "priority"): {option["value"]: option["label"] for option in TODO_PRIORITY_OPTIONS},
    ("todo_items", "responsibility"): {option["value"]: option["label"] for option in TODO_RESPONSIBILITY_OPTIONS},
}
# Columns whose stored value is a machine word. A value with no entry above is shown with its underscores as spaces and a capital first letter, never raw.
FACT_ENUM_COLUMNS = frozenset({("agent_tasks", "latest_status"), ("agent_tasks", "origin_type")} | set(FACT_VALUE_LABELS))


def fact_value_label(table: str, column: str, value: Any) -> Any:
    """The display text for a stored enum value, or the value unchanged for a column that holds free text."""
    key = (table, column)
    if key not in FACT_ENUM_COLUMNS or not isinstance(value, str) or not value.strip():
        return value
    labels = FACT_VALUE_LABELS.get(key, {})
    if value in labels:
        return labels[value]
    if key == ("agent_checklist_items", "done_basis"):
        return value
    spaced = value.strip().replace("_", " ")
    return spaced[:1].upper() + spaced[1:]

# column, label, kind, max length, options. Column names are fixed here and never come from a request, so they are safe to put in SQL.
_EDITABLE: Dict[str, Tuple[Tuple[str, str, str, Optional[int], Optional[List[Dict[str, str]]]], ...]] = {
    "agent_checklist_items": (
        ("title", "Title", "text", MAX_TITLE_CHARS, None),
        ("detail", "Detail", "multiline", MAX_DETAIL_CHARS, None),
        ("status", "Status", "select", None, CHECKLIST_STATUS_OPTIONS),
        ("required", "Required", "boolean", None, None),
        ("waiting_on", "Waiting on", "text", MAX_WAITING_ON_CHARS, None),
        ("note", "Note", "multiline", MAX_ITEM_NOTE_CHARS, None),
    ),
    "todo_items": (
        ("title", "Title", "text", TODO_TITLE_MAX_CHARS, None),
        ("description", "Description", "multiline", TODO_DESCRIPTION_MAX_CHARS, None),
        ("priority", "Priority", "select", None, TODO_PRIORITY_OPTIONS),
        ("responsibility", "Responsibility", "select", None, TODO_RESPONSIBILITY_OPTIONS),
        ("due_at", "Due", "date", None, None),
    ),
    "agent_tasks": (("title", "Title", "text", None, None),),
    "conversations": (("title", "Title", "text", None, None),),
}
_REVISIONED_TABLES = frozenset({"agent_checklist_items", "todo_items"})
_ARCHIVABLE_TABLES = frozenset({"agent_checklist_items", "agent_tasks"})


def _entity_meta(entity: Any) -> Dict[str, Any]:
    try:
        parsed = json.loads(entity["metadata_json"] or "{}")
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _field_entry(key: str, label: str, kind: str, value: Any, max_length: Optional[int], options: Optional[List[Dict[str, str]]]) -> Dict[str, Any]:
    return {"key": key, "label": label, "kind": kind, "value": value, "max_length": max_length, "options": options}


def record_block(conn: Any, entity: Any) -> Dict[str, Any]:
    table = entity["source_table"]
    record_id = entity["source_record_id"]
    graph_native = not table
    block: Dict[str, Any] = {
        "graph_native": graph_native,
        "source_table": table,
        "source_record_id": record_id,
        "revision": None,
        "archived": False,
        "root_task_id": None,
        "removed_from_graph": entity["status"] == "archived" and bool(_entity_meta(entity).get(REMOVED_FLAG)),
        "aliases_editable": graph_native and entity["entity_type"] not in READ_ONLY_TYPES,
    }
    if graph_native or not record_id:
        return block
    try:
        if table in _REVISIONED_TABLES:
            row = conn.execute(f"SELECT revision FROM {table} WHERE id = ?", (record_id,)).fetchone()
            block["revision"] = int(row["revision"]) if row is not None and row["revision"] is not None else None
        if table in _ARCHIVABLE_TABLES:
            row = conn.execute(f"SELECT archived_at FROM {table} WHERE id = ?", (record_id,)).fetchone()
            block["archived"] = bool(row is not None and row["archived_at"])
        if table == "agent_checklist_items":
            row = conn.execute(
                "SELECT s.root_task_id FROM agent_checklist_items i JOIN agent_work_sessions s ON s.id = i.session_id WHERE i.id = ?",
                (record_id,),
            ).fetchone()
            block["root_task_id"] = str(row["root_task_id"]) if row is not None and row["root_task_id"] else None
        elif table == "agent_tasks":
            row = conn.execute("SELECT COALESCE(NULLIF(root_task_id, ''), id) AS root_id FROM agent_tasks WHERE id = ?", (record_id,)).fetchone()
            block["root_task_id"] = str(row["root_id"]) if row is not None else None
    except sqlite3.OperationalError:
        logger.debug("Could not read the record block for %s %s", table, record_id, exc_info=True)
    return block


def aliases_of(conn: Any, entity: Any) -> List[str]:
    if entity["source_table"]:
        return []
    rows = conn.execute("SELECT alias FROM entity_aliases WHERE entity_id = ? ORDER BY created_at ASC", (entity["id"],)).fetchall()
    return [str(row["alias"]) for row in rows]


def _meeting_metadata(entity: Any) -> Optional[Dict[str, Any]]:
    try:
        from api.services.meetings.meeting_recorder import MeetingRecorder

        metadata = MeetingRecorder.load_metadata(str(entity["source_record_id"]))
        return metadata.to_dict() if metadata is not None else None
    except Exception:
        logger.debug("Could not read the meeting metadata for %s", entity["source_record_id"], exc_info=True)
        return None


def _meeting_fields(entity: Any) -> List[Dict[str, Any]]:
    data = _meeting_metadata(entity)
    if data is None:
        return []
    from api.routes.meetings.meeting_grouping import clean_meeting_name

    participants = [str(item).strip() for item in (data.get("participants") or []) if str(item).strip()]
    return [
        _field_entry("name", "Name", "text", clean_meeting_name(data), None, None),
        _field_entry("purpose", "Purpose", "multiline", str(data.get("purpose") or ""), None, None),
        _field_entry("participants", "Participants", "list", participants, None, None),
    ]


def editable_fields(conn: Any, entity: Any) -> List[Dict[str, Any]]:
    from .entity_details import _iso_utc

    table = entity["source_table"]
    if not table:
        if entity["entity_type"] in NAME_OWNED_BY_RECORD_TYPES or entity["entity_type"] in READ_ONLY_TYPES or entity["status"] != "active":
            return []
        return [
            _field_entry("display_name", "Name", "text", str(entity["display_name"]), MAX_DISPLAY_NAME_CHARS, None),
            _field_entry("summary", "Summary", "multiline", str(entity["summary"] or ""), MAX_SUMMARY_CHARS, None),
        ]
    if table == "meetings":
        return _meeting_fields(entity)
    spec = _EDITABLE.get(table)
    if spec is None or not entity["source_record_id"]:
        return []
    columns = ", ".join(column for column, _label, _kind, _max, _options in spec)
    try:
        row = conn.execute(f"SELECT {columns} FROM {table} WHERE id = ?", (entity["source_record_id"],)).fetchone()
    except sqlite3.OperationalError:
        logger.debug("Could not read the editable fields of %s %s", table, entity["source_record_id"], exc_info=True)
        return []
    if row is None:
        return []
    fields: List[Dict[str, Any]] = []
    for column, label, kind, max_length, options in spec:
        raw = row[column]
        if kind == "boolean":
            value: Any = bool(raw)
        elif kind == "datetime":
            value = _iso_utc(raw) or ""
        elif kind == "date":
            value = (_iso_utc(raw) or "")[:10]
        else:
            value = str(raw or "")
        if table == "agent_tasks" and column == "title" and not value:
            value = str(entity["display_name"])
        fields.append(_field_entry(column, label, kind, value, max_length, options))
    return fields


def record_facts(entity: Any) -> List[Dict[str, Any]]:
    """Display facts for a record whose data does not live in a table, shaped like the entries of `fields`."""
    if entity["source_table"] != "meetings":
        return []
    data = _meeting_metadata(entity)
    if data is None:
        return []
    from .entity_details import _field

    participants = ", ".join(str(item).strip() for item in (data.get("participants") or []) if str(item).strip())
    facts: List[Dict[str, Any]] = []
    for key, label, value in (("purpose", "Purpose", data.get("purpose")), ("participants", "Participants", participants)):
        fact = _field(key, label, value, "text")
        if fact:
            facts.append(fact)
    return facts
