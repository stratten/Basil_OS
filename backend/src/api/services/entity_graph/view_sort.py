"""Sort keys for graph views: the SQL behind each key and which keys apply to a result.

The keys offered for a view are counted from the items that match it, so a field such as priority is offered only when something in view has a value for it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence

ATTRIBUTE_SORT_PREFIX = "attr:"
_ATTRIBUTE_KEY_PATTERN = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
_SORTABLE_ATTRIBUTE_TYPES = ("number", "date", "text", "enum")
# Attribute keys that mirror a built-in work-state column are offered through the built-in key instead.
_RESERVED_ATTRIBUTE_KEYS = frozenset({"priority", "severity", "effort", "due", "due_at"})

# Joined only when a custom sort is used, so the default queries are unchanged.
SORT_JOINS_SQL = (
    "LEFT JOIN agent_tasks sort_task ON e.source_table = 'agent_tasks' AND sort_task.id = e.source_record_id "
    "LEFT JOIN agent_checklist_items sort_item ON e.source_table = 'agent_checklist_items' AND sort_item.id = e.source_record_id "
    "LEFT JOIN todo_items sort_todo ON e.source_table = 'todo_items' AND sort_todo.id = e.source_record_id"
)

_ACTIVITY_SQL = (
    "COALESCE(datetime(NULLIF(sort_task.last_turn_timestamp, '')), datetime(sort_item.updated_at), "
    "datetime(sort_todo.updated_at), datetime(e.updated_at))"
)
_CREATED_SQL = (
    "COALESCE(datetime(sort_task.created_at), datetime(sort_task.timestamp), datetime(sort_item.created_at), "
    "datetime(sort_todo.created_at), datetime(e.created_at))"
)


@dataclass(frozen=True)
class BuiltinSort:
    key: str
    label: str
    value_type: str
    expression: str


BUILTIN_SORTS: Sequence[BuiltinSort] = (
    BuiltinSort("activity", "Recent activity", "date", _ACTIVITY_SQL),
    BuiltinSort("created", "Created", "date", _CREATED_SQL),
    BuiltinSort("name", "Name", "text", "LOWER(e.display_name)"),
    BuiltinSort("priority", "Priority", "number", "ws.priority_num"),
    BuiltinSort("severity", "Severity", "number", "ws.severity_num"),
    BuiltinSort("effort", "Effort", "number", "ws.effort_num"),
    BuiltinSort("due", "Due date", "date", "datetime(NULLIF(ws.due_at, ''))"),
)
_BUILTIN_BY_KEY: Dict[str, BuiltinSort] = {item.key: item for item in BUILTIN_SORTS}
# The same table, public, so the field filters resolve a field to exactly the SQL its sort key uses.
BUILTIN_BY_KEY = _BUILTIN_BY_KEY
_ALWAYS_OFFERED = ("activity", "created", "name")
_OFFERED_WHEN_PRESENT = ("priority", "severity", "effort", "due")


@dataclass(frozen=True)
class SortClause:
    joins_sql: str
    order_sql: str
    order_params: tuple


def build_sort_clause(sort_by: Optional[str], sort_dir: str) -> Optional[SortClause]:
    """The ORDER BY for a sort key, or None when there is no key or the key is not recognized."""
    if not sort_by:
        return None
    direction = "ASC" if sort_dir == "asc" else "DESC"
    builtin = _BUILTIN_BY_KEY.get(sort_by)
    if builtin is not None:
        expression = builtin.expression
        params: tuple = ()
    elif sort_by.startswith(ATTRIBUTE_SORT_PREFIX) and _ATTRIBUTE_KEY_PATTERN.match(sort_by[len(ATTRIBUTE_SORT_PREFIX):]):
        key = sort_by[len(ATTRIBUTE_SORT_PREFIX):]
        expression = (
            "(SELECT COALESCE(sa.num_value, sa.date_value, sa.text_value) FROM entity_attributes sa "
            "WHERE sa.entity_id = e.id AND sa.attr_key = ? AND sa.state = 'active')"
        )
        params = (key, key)
    else:
        return None
    order_sql = f"({expression}) IS NULL ASC, ({expression}) {direction}, e.id ASC"
    return SortClause(joins_sql=SORT_JOINS_SQL, order_sql=order_sql, order_params=params)


def collect_sort_counts(conn: Any, where_sql: str, params: Sequence[Any]) -> Dict[str, Any]:
    """How many matching items have a value for each optional sort key. `where_sql` is the view's own WHERE clause, so the counts follow every filter."""
    row = conn.execute(
        f"""
        SELECT COUNT(ws.priority_num) AS priority,
               COUNT(ws.severity_num) AS severity,
               COUNT(ws.effort_num) AS effort,
               COUNT(NULLIF(ws.due_at, '')) AS due
        FROM graph_entities e
        LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
        LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
        WHERE {where_sql}
        """,
        tuple(params),
    ).fetchone()
    type_list = ",".join("?" for _ in _SORTABLE_ATTRIBUTE_TYPES)
    attribute_rows = conn.execute(
        f"""
        SELECT sa.attr_key AS attr_key, sa.value_type AS value_type, COUNT(DISTINCT sa.entity_id) AS cnt
        FROM entity_attributes sa
        JOIN graph_entities e ON e.id = sa.entity_id
        LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
        LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
        WHERE sa.state = 'active' AND sa.value_type IN ({type_list}) AND {where_sql}
        GROUP BY sa.attr_key, sa.value_type
        """,
        (*_SORTABLE_ATTRIBUTE_TYPES, *params),
    ).fetchall()
    counts: Dict[str, Any] = {key: int(row[key] or 0) if row else 0 for key in _OFFERED_WHEN_PRESENT}
    counts["attributes"] = [(str(r["attr_key"]), str(r["value_type"]), int(r["cnt"])) for r in attribute_rows]
    return counts


def _humanize_key(key: str) -> str:
    spaced = key.replace("_", " ").replace("-", " ").replace(".", " ").strip()
    return spaced[:1].upper() + spaced[1:] if spaced else key


def build_sortable_fields(counts: Dict[str, Any], total: int, attribute_labels: Dict[str, str]) -> List[Dict[str, Any]]:
    """The sort keys that apply to the matching items, each with how many items carry a value. Empty when nothing matches."""
    if total <= 0:
        return []
    fields: List[Dict[str, Any]] = []
    for key in _ALWAYS_OFFERED:
        builtin = _BUILTIN_BY_KEY[key]
        fields.append({"key": key, "label": builtin.label, "value_type": builtin.value_type, "count": total})
    for key in _OFFERED_WHEN_PRESENT:
        if counts.get(key, 0) > 0:
            builtin = _BUILTIN_BY_KEY[key]
            fields.append({"key": key, "label": builtin.label, "value_type": builtin.value_type, "count": counts[key]})
    best: Dict[str, tuple] = {}
    for attr_key, value_type, count in counts.get("attributes", []):
        if attr_key in _RESERVED_ATTRIBUTE_KEYS or not _ATTRIBUTE_KEY_PATTERN.match(attr_key):
            continue
        if attr_key not in best or count > best[attr_key][1]:
            best[attr_key] = (value_type, count)
    attribute_fields = [
        {
            "key": f"{ATTRIBUTE_SORT_PREFIX}{attr_key}",
            "label": attribute_labels.get(attr_key) or _humanize_key(attr_key),
            "value_type": value_type,
            "count": count,
        }
        for attr_key, (value_type, count) in best.items()
    ]
    attribute_fields.sort(key=lambda field: str(field["label"]).lower())
    return fields + attribute_fields


def load_last_activity(conn: Any, entity_ids: Sequence[str]) -> Dict[str, Optional[str]]:
    """The last-activity time of each item as a UTC ISO timestamp, defined exactly as the "activity" sort defines it, or None when the item has no time to go on.

    The map ranks what to draw by this, so a task worked on three days ago can outrank one with far more items that has sat for two months.
    """
    ids = list(entity_ids)
    result: Dict[str, Optional[str]] = {}
    for start in range(0, len(ids), 400):
        chunk = ids[start:start + 400]
        placeholders = ",".join("?" for _ in chunk)
        rows = conn.execute(
            f"SELECT e.id AS entity_id, {_ACTIVITY_SQL} AS last_activity FROM graph_entities e {SORT_JOINS_SQL} WHERE e.id IN ({placeholders})",
            chunk,
        ).fetchall()
        for row in rows:
            value = row["last_activity"]
            result[row["entity_id"]] = f"{str(value).replace(' ', 'T')}Z" if value else None
    return result


def load_created_at(conn: Any, entity_ids: Sequence[str]) -> Dict[str, Optional[str]]:
    """The created time of each item as a UTC ISO timestamp, defined exactly as the "created" sort defines it, or None when the item has no time to go on."""
    ids = list(entity_ids)
    result: Dict[str, Optional[str]] = {}
    for start in range(0, len(ids), 400):
        chunk = ids[start:start + 400]
        placeholders = ",".join("?" for _ in chunk)
        rows = conn.execute(
            f"SELECT e.id AS entity_id, {_CREATED_SQL} AS created FROM graph_entities e {SORT_JOINS_SQL} WHERE e.id IN ({placeholders})",
            chunk,
        ).fetchall()
        for row in rows:
            value = row["created"]
            result[row["entity_id"]] = f"{str(value).replace(' ', 'T')}Z" if value else None
    return result
