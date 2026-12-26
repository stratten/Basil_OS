"""Editing and removing attribute definitions and the values set under them.

These run inside a caller-owned transaction, in the same style as `merge.py`, so the repository's thin methods own the connection and the commit.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Dict, List, Optional

from ..schema_management.entity_graph_schema import SEEDED_ATTRIBUTE_KEYS
from .repository import (
    EntityGraphError,
    _record_event_locked,
    _sync_work_state_attr_projection_locked,
    normalize_attr_key,
)

# Keys whose values are mirrored into the work-state numbers the map and lists rank by. Removing one clears that number as well.
WORK_STATE_MIRRORED_KEYS = frozenset({"severity", "priority", "effort", "due_at"})

MAX_LABEL_CHARS = 80
MAX_DESCRIPTION_CHARS = 400


def attribute_definition_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    """A definition row as the API returns it: enum values parsed and the integer flags as booleans."""
    item = dict(row)
    item["enum_values"] = json.loads(item.pop("enum_values_json")) if item.get("enum_values_json") else None
    item["is_builtin"] = bool(item["is_builtin"])
    item["ui_editable"] = bool(item.get("ui_editable", 1))
    item["ui_filterable"] = bool(item.get("ui_filterable", 1))
    item["is_protected"] = item["is_builtin"] and item["key"] in SEEDED_ATTRIBUTE_KEYS
    return item


def _clean_enum_values(values: List[str]) -> List[str]:
    cleaned: List[str] = []
    for value in values:
        text = str(value).strip()
        if text and text not in cleaned:
            cleaned.append(text)
    if not cleaned:
        raise EntityGraphError("An enum field needs at least one value.")
    return cleaned


def update_attribute_definition_locked(
    conn: sqlite3.Connection,
    definition_id: str,
    *,
    label: Optional[str] = None,
    description: Optional[str] = None,
    enum_values: Optional[List[str]] = None,
    ui_editable: Optional[bool] = None,
    ui_filterable: Optional[bool] = None,
) -> Optional[Dict[str, Any]]:
    """Changes the label, description, enum values, and the two interface flags of one definition. The key, type, and scope are not changed here, because stored values were written under them. A field left as None stays as it is. Returns None when the definition does not exist."""
    existing = conn.execute("SELECT * FROM attribute_definitions WHERE id = ?", (definition_id,)).fetchone()
    if existing is None:
        return None

    assignments: List[str] = []
    params: List[Any] = []
    if label is not None:
        clean_label = label.strip()[:MAX_LABEL_CHARS]
        if not clean_label:
            raise EntityGraphError("A field needs a label.")
        assignments.append("label = ?")
        params.append(clean_label)
    if description is not None:
        assignments.append("description = ?")
        params.append(description.strip()[:MAX_DESCRIPTION_CHARS])
    if enum_values is not None:
        if existing["value_type"] != "enum":
            raise EntityGraphError("Only an enum field has a list of values.")
        assignments.append("enum_values_json = ?")
        params.append(json.dumps(_clean_enum_values(enum_values)))
    if ui_editable is not None:
        assignments.append("ui_editable = ?")
        params.append(1 if ui_editable else 0)
    if ui_filterable is not None:
        assignments.append("ui_filterable = ?")
        params.append(1 if ui_filterable else 0)
    if assignments:
        assignments.append("updated_at = CURRENT_TIMESTAMP")
        conn.execute(f"UPDATE attribute_definitions SET {', '.join(assignments)} WHERE id = ?", (*params, definition_id))
    return attribute_definition_to_dict(conn.execute("SELECT * FROM attribute_definitions WHERE id = ?", (definition_id,)).fetchone())


def delete_entity_attribute_locked(
    conn: sqlite3.Connection,
    *,
    entity_id: str,
    attr_key: str,
    actor: str = "user",
) -> Dict[str, int]:
    """Clears one field on one entity. A scalar field loses its stored value. An entity_ref field has its link (a belongs_to edge whose role is the key) marked undone, the same state a removed link takes elsewhere, so it can be restored from history. Returns how many values and links were removed, both 0 when the field was not set, which makes the call safe to repeat."""
    clean_key = normalize_attr_key(attr_key)
    entity = conn.execute("SELECT id, entity_type FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
    if entity is None:
        raise EntityGraphError(f"Target entity not found: {entity_id}")

    definition = conn.execute(
        """
        SELECT value_type FROM attribute_definitions
        WHERE key = ? AND (entity_type = ? OR entity_type IS NULL)
        ORDER BY CASE WHEN entity_type = ? THEN 0 ELSE 1 END
        LIMIT 1
        """,
        (clean_key, entity["entity_type"], entity["entity_type"]),
    ).fetchone()

    links_removed = 0
    values_removed = 0
    if definition is not None and definition["value_type"] == "entity_ref":
        edges = conn.execute(
            """
            SELECT id FROM graph_edges
            WHERE from_entity_id = ? AND edge_type = 'belongs_to' AND role = ? AND state IN ('active', 'suggested')
            """,
            (entity_id, clean_key),
        ).fetchall()
        for edge in edges:
            conn.execute(
                "UPDATE graph_edges SET state = 'undone', last_actor = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (actor, edge["id"]),
            )
            _record_event_locked(conn, event_kind="edge_undone", target_kind="edge", target_id=edge["id"], actor=actor, payload={"attr_key": clean_key})
            links_removed += 1
    else:
        rows = conn.execute("SELECT id FROM entity_attributes WHERE entity_id = ? AND attr_key = ?", (entity_id, clean_key)).fetchall()
        for row in rows:
            _record_event_locked(conn, event_kind="attribute_removed", target_kind="attribute", target_id=row["id"], actor=actor, payload={"attr_key": clean_key, "entity_id": entity_id})
            values_removed += 1
        if rows:
            conn.execute("DELETE FROM entity_attributes WHERE entity_id = ? AND attr_key = ?", (entity_id, clean_key))
            if clean_key in WORK_STATE_MIRRORED_KEYS:
                _sync_work_state_attr_projection_locked(conn, entity_id=entity_id, attr_key=clean_key, value=None)
    return {"values_removed": values_removed, "links_removed": links_removed}
