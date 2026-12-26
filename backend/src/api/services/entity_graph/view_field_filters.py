"""Filters on any field of an item in a graph view: its built-in fields (recent activity, created, name, priority, severity, effort, due date) and every field you define (`attr:<key>`).

One filter shape serves the view's `field_filters` and a render rule's `field_matches`, so "older than two months", "priority 3 or above", or "region is EMEA" are written the same way whichever field they name. The built-in fields use the same SQL as the matching sort keys, so a filter and a sort on a field always agree about what the field holds.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Literal, Optional, Tuple

from pydantic import BaseModel, Field, model_validator

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.attribute_filter_sql import (
    attribute_filter_clause,
    resolve_attribute_value_types,
)

from .view_sort import ATTRIBUTE_SORT_PREFIX, BUILTIN_BY_KEY, SORT_JOINS_SQL

MAX_FIELD_FILTERS = 12
MAX_FILTER_VALUES = 200

FieldFilterOp = Literal[
    "eq", "neq", "in", "gt", "gte", "lt", "lte", "contains", "missing", "exists", "older_than_days", "within_days"
]

_COMPARISON_OPS = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
_RELATIVE_OPS = ("older_than_days", "within_days")
_NO_VALUE_OPS = ("missing", "exists")
_ATTRIBUTE_KEY_PATTERN = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")

FIELD_FILTER_DESCRIPTION = (
    "A condition on one field of each item. `field` is one of activity (last activity), created, name, priority, severity, effort, due, or attr:<field key> for a field you defined. "
    "`op` is eq, neq, in, gt, gte, lt, lte, contains, missing, exists, or, for date fields only, older_than_days (no activity or date newer than N days ago: an item untouched for at least that long) and within_days (a date in the last N days). "
    "Dates take a calendar day such as 2026-10-25 or a full timestamp, and the relative operators keep their meaning in a saved view. Items with no value for the field fail the condition unless include_missing is true."
)


def field_value_type(field: str) -> Optional[str]:
    """The value type of a built-in field, or None for a field you defined, whose type comes from its definition."""
    builtin = BUILTIN_BY_KEY.get(field)
    return builtin.value_type if builtin is not None else None


def is_attribute_field(field: str) -> bool:
    return field.startswith(ATTRIBUTE_SORT_PREFIX) and bool(_ATTRIBUTE_KEY_PATTERN.match(field[len(ATTRIBUTE_SORT_PREFIX):]))


def parse_filter_date(value: Any) -> Tuple[bool, str]:
    """A date value as (whole_day, normalized text): `YYYY-MM-DD` for a calendar day, or `YYYY-MM-DD HH:MM:SS` in UTC for a timestamp. Raises ValueError for anything else."""
    text = str(value).strip()
    if not text:
        raise ValueError("A date filter needs a date such as 2026-10-25.")
    try:
        if len(text) == 10:
            return True, datetime.strptime(text, "%Y-%m-%d").strftime("%Y-%m-%d")
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as error:
        raise ValueError(f"'{text}' is not a date. Use a calendar day such as 2026-10-25 or a full timestamp.") from error
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc)
    return False, parsed.strftime("%Y-%m-%d %H:%M:%S")


def _positive_days(value: Any) -> float:
    try:
        days = float(value)
    except (TypeError, ValueError) as error:
        raise ValueError("older_than_days and within_days take a number of days.") from error
    if not 0 < days <= 36500:
        raise ValueError("The number of days must be greater than 0 and at most 36500.")
    return days


def _values_of(value: Any) -> List[Any]:
    if isinstance(value, (list, tuple)):
        return list(value)[:MAX_FILTER_VALUES]
    return [value]


class FieldFilter(BaseModel):
    field: str = Field(max_length=80, description=FIELD_FILTER_DESCRIPTION)
    op: FieldFilterOp = "eq"
    value: Any = None
    include_missing: bool = Field(default=False, description="Also match items where the field has no value.")

    @model_validator(mode="after")
    def _validate(self) -> "FieldFilter":
        builtin_type = field_value_type(self.field)
        if builtin_type is None and not is_attribute_field(self.field):
            known = ", ".join(sorted(BUILTIN_BY_KEY))
            raise ValueError(f"'{self.field}' is not a field. Use one of {known}, or attr:<field key> for a field you defined.")
        if self.op in _NO_VALUE_OPS:
            return self
        if self.op in _RELATIVE_OPS:
            if builtin_type is not None and builtin_type != "date":
                raise ValueError(f"{self.op} only applies to date fields, and '{self.field}' is not one.")
            _positive_days(self.value)
            return self
        if self.value is None or self.value == "" or self.value == []:
            raise ValueError(f"The '{self.op}' condition on '{self.field}' needs a value.")
        if self.op in _COMPARISON_OPS and builtin_type in ("text", "enum", "boolean"):
            raise ValueError(f"'{self.field}' is text, so it cannot be compared with {self.op}. Use eq, neq, in, or contains.")
        if self.op == "contains" and builtin_type is not None and builtin_type != "text":
            raise ValueError(f"contains only applies to text fields, and '{self.field}' is not one.")
        if builtin_type == "date":
            for item in _values_of(self.value):
                parse_filter_date(item)
        elif builtin_type == "number":
            for item in _values_of(self.value):
                try:
                    float(item)
                except (TypeError, ValueError) as error:
                    raise ValueError(f"'{self.field}' is a number, and '{item}' is not.") from error
        return self


def attribute_keys_of(filters: Iterable[FieldFilter]) -> List[str]:
    return [item.field[len(ATTRIBUTE_SORT_PREFIX):] for item in filters if item.field.startswith(ATTRIBUTE_SORT_PREFIX)]


def _builtin_clause(item: FieldFilter, now: datetime) -> Tuple[str, List[Any]]:
    builtin = BUILTIN_BY_KEY[item.field]
    expression = f"({builtin.expression})"
    value_type = builtin.value_type
    params: List[Any] = []
    if item.op == "exists":
        condition = f"{expression} IS NOT NULL"
    elif item.op == "missing":
        condition = f"{expression} IS NULL"
    elif item.op in _RELATIVE_OPS:
        cutoff = (now - timedelta(days=_positive_days(item.value))).strftime("%Y-%m-%d %H:%M:%S")
        condition = f"{expression} {'<' if item.op == 'older_than_days' else '>='} ?"
        params.append(cutoff)
    elif value_type == "number":
        numbers = [float(entry) for entry in _values_of(item.value)]
        condition, params = _scalar_condition(expression, item.op, numbers)
    elif value_type == "date":
        condition, params = _date_condition(expression, item.op, _values_of(item.value))
    else:
        texts = [str(entry).lower() for entry in _values_of(item.value)]
        condition, params = _scalar_condition(expression, item.op, texts)
    if item.include_missing and item.op not in _NO_VALUE_OPS:
        condition = f"({condition} OR {expression} IS NULL)"
    # The subquery repeats the sort joins under the same aliases, so the field means here exactly what it means to the sort.
    sql = (
        "e.id IN (SELECT e.id FROM graph_entities e "
        f"{SORT_JOINS_SQL} LEFT JOIN entity_work_state ws ON ws.entity_id = e.id WHERE {condition})"
    )
    return sql, params


def _scalar_condition(expression: str, op: str, values: List[Any]) -> Tuple[str, List[Any]]:
    if op == "contains":
        return f"{expression} LIKE ?", [f"%{values[0]}%"]
    if op in _COMPARISON_OPS:
        return f"{expression} {_COMPARISON_OPS[op]} ?", [values[0]]
    if op == "in":
        placeholders = ",".join("?" for _ in values)
        return f"{expression} IN ({placeholders})", list(values)
    comparator = "!=" if op == "neq" else "="
    return f"{expression} {comparator} ?", [values[0]]


def _date_condition(expression: str, op: str, values: List[Any]) -> Tuple[str, List[Any]]:
    parsed = [parse_filter_date(entry) for entry in values]
    # A calendar day compares by day, so "on or before 2026-10-25" includes everything that day.
    def left(whole_day: bool) -> str:
        return f"substr({expression}, 1, 10)" if whole_day else expression

    if op in _COMPARISON_OPS:
        whole_day, text = parsed[0]
        return f"{left(whole_day)} {_COMPARISON_OPS[op]} ?", [text]
    if op == "in":
        clauses = [f"{left(whole_day)} = ?" for whole_day, _ in parsed]
        return "(" + " OR ".join(clauses) + ")", [text for _, text in parsed]
    whole_day, text = parsed[0]
    comparator = "!=" if op == "neq" else "="
    return f"{left(whole_day)} {comparator} ?", [text]


def _attribute_clause(item: FieldFilter, value_types: Dict[str, str], now: datetime) -> Tuple[str, List[Any]]:
    key = item.field[len(ATTRIBUTE_SORT_PREFIX):]
    value_type = value_types.get(key)
    op = item.op
    value = item.value
    if op in _RELATIVE_OPS:
        if value_type != "date":
            raise ValueError(f"{op} only applies to date fields, and '{key}' is not defined as one.")
        value = (now - timedelta(days=_positive_days(item.value))).strftime("%Y-%m-%d")
        op = "lt" if op == "older_than_days" else "gte"
    return attribute_filter_clause(key=key, op=op, value=value, value_type=value_type, include_missing=item.include_missing)


def field_filter_clauses(conn: Any, filters: Iterable[FieldFilter], now: Optional[datetime] = None) -> List[Tuple[str, List[Any]]]:
    """One (sql, params) condition per filter. `now` is the moment the relative operators count back from, and defaults to the current time in UTC."""
    items = list(filters)
    moment = now or datetime.now(timezone.utc)
    value_types = resolve_attribute_value_types(conn, attribute_keys_of(items))
    return [
        _attribute_clause(item, value_types, moment) if item.field.startswith(ATTRIBUTE_SORT_PREFIX) else _builtin_clause(item, moment)
        for item in items
    ]
