"""SQL for filtering entities by the fields set on them (attribute values and entity_ref links).

Both the Pensieve view query and the Agent Task window history query build their filters here, so a field filters the same way in each.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Dict, Iterable, List, Optional, Tuple

MAX_FILTER_VALUES = 200

# Any stored value counts as "set", whichever column the field's type keeps it in.
_HAS_VALUE = "(a.text_value IS NOT NULL AND a.text_value != '') OR a.num_value IS NOT NULL OR a.date_value IS NOT NULL OR a.bool_value IS NOT NULL OR a.json_value IS NOT NULL"

_COMPARISON_OPS = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}


def resolve_attribute_value_types(conn: sqlite3.Connection, keys: Iterable[str]) -> Dict[str, str]:
    """The value type of each field key, from its definition. A key with no definition is absent, and filters on it compare as text, which is how they behaved before fields were typed."""
    wanted = sorted({key for key in keys if key})
    if not wanted:
        return {}
    placeholders = ",".join("?" for _ in wanted)
    rows = conn.execute(
        f"SELECT key, value_type FROM attribute_definitions WHERE key IN ({placeholders}) ORDER BY is_builtin DESC, CASE WHEN entity_type IS NULL THEN 0 ELSE 1 END",
        wanted,
    ).fetchall()
    resolved: Dict[str, str] = {}
    for row in rows:
        resolved.setdefault(str(row["key"]), str(row["value_type"]))
    return resolved


def _as_list(value: Any) -> List[Any]:
    if isinstance(value, (list, tuple)):
        return list(value)[:MAX_FILTER_VALUES]
    return [value]


def _as_bool_int(value: Any) -> int:
    if isinstance(value, str):
        return 1 if value.strip().lower() in ("1", "true", "yes", "on") else 0
    return 1 if bool(value) else 0


def _scalar_column(value_type: Optional[str]) -> str:
    if value_type == "number":
        return "a.num_value"
    if value_type == "date":
        return "substr(a.date_value, 1, 10)"
    if value_type == "boolean":
        return "a.bool_value"
    return "a.text_value"


def _scalar_values(value_type: Optional[str], values: List[Any]) -> List[Any]:
    if value_type == "number":
        return [float(item) for item in values]
    if value_type == "date":
        return [str(item)[:10] for item in values]
    if value_type == "boolean":
        return [_as_bool_int(item) for item in values]
    return [str(item) for item in values]


def attribute_filter_clause(
    *,
    key: str,
    op: str,
    value: Any,
    value_type: Optional[str] = None,
    include_missing: bool = False,
    entity_id_sql: str = "e.id",
) -> Tuple[str, List[Any]]:
    """One WHERE condition for a field filter, as (sql, params).

    `op` is eq, neq, in, gt, gte, lt, lte, contains, missing, or exists. `value_type` is the field's type from its definition and picks the column and the comparison. An entity_ref field is stored as active belongs_to links whose role is the key, so it matches on those, and its values are target entity ids. `include_missing` also matches entities where the field is not set, which is how the dialog's "No value" choice combines with picked values and with a comparison such as "more than 3". `entity_id_sql` is the expression for the entity being filtered, so a query keyed on something other than `e` can reuse this.
    """
    if value_type == "entity_ref":
        return _entity_ref_clause(key, op, value, include_missing, entity_id_sql)

    base = f"a.entity_id = {entity_id_sql} AND a.attr_key = ? AND a.state = 'active'"
    has_value = f"EXISTS (SELECT 1 FROM entity_attributes a WHERE {base} AND ({_HAS_VALUE}))"
    no_value = f"NOT EXISTS (SELECT 1 FROM entity_attributes a WHERE {base} AND ({_HAS_VALUE}))"
    if op == "exists":
        return has_value, [key]
    if op == "missing":
        return no_value, [key]

    column = _scalar_column(value_type)
    if op in _COMPARISON_OPS:
        # An untyped field compares as a number when given one, and as a date otherwise, as it did before fields were typed.
        compare_as = value_type if value_type in ("number", "date") else ("number" if isinstance(value, (int, float)) and not isinstance(value, bool) else "date")
        column = _scalar_column(compare_as)
        compared = _scalar_values(compare_as, [value])[0]
        matched = f"EXISTS (SELECT 1 FROM entity_attributes a WHERE {base} AND {column} {_COMPARISON_OPS[op]} ?)"
        if include_missing:
            return f"({matched} OR {no_value})", [key, compared, key]
        return matched, [key, compared]
    if op == "contains":
        matched = f"EXISTS (SELECT 1 FROM entity_attributes a WHERE {base} AND LOWER(a.text_value) LIKE ?)"
        if include_missing:
            return f"({matched} OR {no_value})", [key, f"%{str(value).lower()}%", key]
        return matched, [key, f"%{str(value).lower()}%"]

    values = _scalar_values(value_type, _as_list(value))
    if op == "in" or (op == "eq" and include_missing):
        if not values:
            return (no_value, [key]) if include_missing else ("0", [])
        placeholders = ",".join("?" for _ in values)
        matched = f"EXISTS (SELECT 1 FROM entity_attributes a WHERE {base} AND {column} IN ({placeholders}))"
        params: List[Any] = [key, *values]
        if include_missing:
            return f"({matched} OR {no_value})", [*params, key]
        return matched, params
    comparator = "!=" if op == "neq" else "="
    matched = f"EXISTS (SELECT 1 FROM entity_attributes a WHERE {base} AND {column} {comparator} ?)"
    params = [key, values[0] if values else ""]
    if include_missing:
        return f"({matched} OR {no_value})", [*params, key]
    return matched, params


def _entity_ref_clause(key: str, op: str, value: Any, include_missing: bool, entity_id_sql: str) -> Tuple[str, List[Any]]:
    base = f"g.from_entity_id = {entity_id_sql} AND g.edge_type = 'belongs_to' AND g.role = ? AND g.state = 'active'"
    has_link = f"EXISTS (SELECT 1 FROM graph_edges g WHERE {base})"
    no_link = f"NOT EXISTS (SELECT 1 FROM graph_edges g WHERE {base})"
    if op == "exists":
        return has_link, [key]
    if op == "missing":
        return no_link, [key]

    targets = [str(item) for item in _as_list(value) if item not in (None, "")]
    if not targets:
        return (no_link, [key]) if include_missing else ("0", [])
    placeholders = ",".join("?" for _ in targets)
    if op == "neq":
        return f"NOT EXISTS (SELECT 1 FROM graph_edges g WHERE {base} AND g.to_entity_id IN ({placeholders}))", [key, *targets]
    matched = f"EXISTS (SELECT 1 FROM graph_edges g WHERE {base} AND g.to_entity_id IN ({placeholders}))"
    if include_missing:
        return f"({matched} OR {no_link})", [key, *targets, key]
    return matched, [key, *targets]
