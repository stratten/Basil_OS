"""The values a field currently holds, with how many entities hold each, for the Filters dialogs. The values of an entity_ref field come most recently active first (`recent_at` is when the newest item pointing at the record last changed), so a dialog can offer the few active ones as shortcuts and search the rest."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)

MAX_VALUES = 200


def _attribute_values_sync(db_path: str, key: str, entity_types: Optional[List[str]]) -> Dict[str, Any]:
    clean_key = (key or "").strip().lower()
    type_scope = ""
    type_params: List[Any] = []
    if entity_types:
        type_scope = f"AND e.entity_type IN ({','.join('?' for _ in entity_types)})"
        type_params = [item.strip().lower() for item in entity_types]

    with get_sync_connection(db_path) as conn:
        definition = conn.execute(
            "SELECT value_type FROM attribute_definitions WHERE key = ? ORDER BY is_builtin DESC LIMIT 1",
            (clean_key,),
        ).fetchone()
        value_type = str(definition["value_type"]) if definition else "text"

        if value_type == "entity_ref":
            rows = conn.execute(
                f"""
                SELECT t.id AS value, t.display_name AS label, COUNT(DISTINCT g.from_entity_id) AS count,
                       MAX(COALESCE(e.updated_at, '')) AS recent_at
                FROM graph_edges g
                JOIN graph_entities e ON e.id = g.from_entity_id AND e.status = 'active' {type_scope}
                JOIN graph_entities t ON t.id = g.to_entity_id AND t.status = 'active'
                WHERE g.edge_type = 'belongs_to' AND g.role = ? AND g.state = 'active'
                GROUP BY t.id
                ORDER BY recent_at DESC, LOWER(t.display_name) ASC
                LIMIT ?
                """,
                (*type_params, clean_key, MAX_VALUES),
            ).fetchall()
            values = [
                {"value": str(row["value"]), "label": str(row["label"]), "count": int(row["count"]), "recent_at": str(row["recent_at"]) or None}
                for row in rows
            ]
        else:
            column = {"number": "a.num_value", "date": "substr(a.date_value, 1, 10)", "boolean": "a.bool_value"}.get(value_type, "a.text_value")
            rows = conn.execute(
                f"""
                SELECT {column} AS value, COUNT(DISTINCT a.entity_id) AS count
                FROM entity_attributes a
                JOIN graph_entities e ON e.id = a.entity_id AND e.status = 'active' {type_scope}
                WHERE a.attr_key = ? AND a.state = 'active' AND {column} IS NOT NULL AND {column} != ''
                GROUP BY {column}
                ORDER BY {column} ASC
                LIMIT ?
                """,
                (*type_params, clean_key, MAX_VALUES),
            ).fetchall()
            values = []
            for row in rows:
                raw = row["value"]
                value: Any = bool(raw) if value_type == "boolean" else raw
                label = ("Yes" if raw else "No") if value_type == "boolean" else str(raw)
                values.append({"value": value, "label": label, "count": int(row["count"])})
        return {"key": clean_key, "value_type": value_type, "values": values}


async def get_attribute_values(db_path: str, key: str, entity_types: Optional[List[str]] = None) -> Dict[str, Any]:
    return await asyncio.to_thread(_attribute_values_sync, db_path, key, entity_types)
