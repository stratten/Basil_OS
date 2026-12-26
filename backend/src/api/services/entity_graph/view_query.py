"""Declarative GraphViewSpec query and aggregation engine backing both 2D/table validation lenses and future 3D constellation renderers."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import json
from typing import Any, Dict, List, Literal, Optional, Sequence, Set

from pydantic import BaseModel, Field

from .edge_classification import is_record_backed_edge
from .view_follow_ups import follow_up_field, load_next_follow_ups
from .view_link_state import LINK_STATE_KEYS, attach_link_state, entity_state_flags, link_state_fields, parse_metadata
from .view_unread import load_unread_node_ids
from .view_field_filters import MAX_FIELD_FILTERS, FieldFilter, field_filter_clauses
from .view_sort import build_sort_clause, build_sortable_fields, collect_sort_counts, load_created_at, load_last_activity

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.attribute_filter_sql import (
    attribute_filter_clause,
    resolve_attribute_value_types,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)


class AttributeFilter(BaseModel):
    key: str
    op: Literal["eq", "neq", "in", "gt", "gte", "lt", "lte", "contains", "missing", "exists"] = "eq"
    value: Any = None
    include_missing: bool = Field(default=False, description="Also match entities where the field is not set. This is how a \"No value\" choice combines with picked values.")


class RenderAttributePredicate(BaseModel):
    key: str
    op: Literal["eq", "neq", "in", "missing", "exists"] = "eq"
    value: Any = None


class GraphRenderPredicate(BaseModel):
    """Predicate matching entity properties and/or view-derived context for declarative render_rules."""

    entity_types: Optional[List[str]] = None
    entity_ids: Optional[List[str]] = None
    work_states: Optional[List[str]] = None
    waiting_on_user: Optional[bool] = None
    decision_pending: Optional[bool] = Field(default=None, description="True matches items with an open structured decision the user has not yet sent; false matches the rest.")
    overdue: Optional[bool] = None
    priority_gte: Optional[int] = None
    severity_gte: Optional[int] = None
    effort_gte: Optional[float] = None
    attribute_matches: List[RenderAttributePredicate] = Field(default_factory=list)
    field_matches: List[FieldFilter] = Field(
        default_factory=list,
        max_length=MAX_FIELD_FILTERS,
        description="Match items by any field with the same conditions as the view's field_filters, such as activity older than 60 days or due before a date. Use this to style items by a field instead of filtering them out.",
    )
    hop_distance_eq: Optional[int] = Field(default=None, ge=0, le=5)
    hop_distance_lte: Optional[int] = Field(default=None, ge=0, le=5)
    degree_gte: Optional[int] = Field(default=None, ge=0)
    has_local_work_links: Optional[bool] = None
    is_stale_external: Optional[bool] = None
    linked_to_entity_ids: Optional[List[str]] = None


class GraphRenderStyle(BaseModel):
    """Per-node visual styling overrides applied when a GraphRenderRule matches."""

    color: Optional[Literal["danger", "warning", "success", "primary", "secondary", "muted"]] = None
    glow: Optional[Literal["none", "soft", "pulse"]] = None
    scale: Optional[float] = Field(default=None, ge=0.6, le=2.0)
    opacity: Optional[float] = Field(default=None, ge=0.15, le=1.0)
    ring_override: Optional[Literal[1, 2, 3]] = None


class GraphRenderRule(BaseModel):
    """Declarative visual rule evaluated against each visible node and surfaced in the Map Key."""

    id: Optional[str] = None
    label: str = ""
    priority: int = 0
    when: GraphRenderPredicate = Field(default_factory=GraphRenderPredicate)
    style: GraphRenderStyle = Field(default_factory=GraphRenderStyle)


# Work states that mean an item no longer needs doing.
FINISHED_WORK_STATES = ("done", "canceled", "archived")


class GraphViewSpec(BaseModel):
    """Declarative view specification evaluated deterministically against SQLite entity graph tables."""

    version: int = 2
    title: str = "Untitled View"
    layout: Literal["grouped_cards", "table", "force_2d", "constellation_3d"] = "grouped_cards"
    entity_types: List[str] = Field(
        default_factory=lambda: ["agent_task", "checklist_item", "todo", "meeting"]
    )
    work_states: Optional[List[str]] = None
    # Leaves out items that are done, canceled, or archived. Unlike work_states, items with no work state at all (people, topics, places) stay, so the context around the open work is not lost.
    hide_finished: bool = Field(default=False, description="Leave out items that are done, canceled, or archived while keeping items that have no work state, such as people, topics, and places.")
    keep_finished_on_open_tasks: bool = Field(default=False, description="Used with hide_finished: keep a finished item when the task that owns it is still open, so finished steps of live work stay visible while finished tasks and their finished records are hidden.")
    active_within_days: Optional[float] = Field(
        default=None,
        gt=0,
        le=3650,
        description="Keep only items with activity in the last N days (fractions allowed; to keep items with NO activity in the last N days, use field_filters with older_than_days): an agent task with a turn in that time, a checklist item or other record under such a task, or any item that changed in that time. Relative, so a saved view keeps meaning 'the last N days'.",
    )
    waiting_on_user_only: bool = False
    decision_pending_only: bool = Field(
        default=False,
        description="Keep only checklist items that hold an open structured decision the user has not yet sent: waiting on the user, with a pending decision, and no answer already sent to the agent. This is the same set that gets the amber ring in the Constellation.",
    )
    min_priority: Optional[int] = Field(
        default=None,
        ge=0,
        le=10,
        description="Keep only items whose priority number is at least this value. Items with no priority number are left out.",
    )
    min_severity: Optional[int] = Field(
        default=None,
        ge=0,
        le=10,
        description="Keep only items whose severity number is at least this value. Items with no severity number are left out.",
    )
    include_archived_tasks: bool = False
    search_query: Optional[str] = None
    attribute_filters: List[AttributeFilter] = Field(default_factory=list)
    field_filters: List[FieldFilter] = Field(
        default_factory=list,
        max_length=MAX_FIELD_FILTERS,
        description="Keep only items that meet every condition, each on any field: activity, created, name, priority, severity, effort, due, or attr:<field key> for a field you defined. Use older_than_days for items untouched for at least that long, such as 'no activity in the last two months', and within_days for a date in the last N days. active_within_days is the shorthand for recent activity.",
    )
    focus_entity_id: Optional[str] = None
    max_hops: int = Field(default=2, ge=1, le=3)
    filter_linked_entity_ids: List[str] = Field(default_factory=list)
    filter_linked_max_hops: int = Field(default=1, ge=1, le=2)
    columns: Optional[List[str]] = None
    saved_view_id: Optional[str] = None
    group_by: Optional[str] = None
    group_by_mode: Literal["entity_ref", "attribute", "entity_type", "work_state"] = "entity_type"
    sort_mode: Literal["balanced", "recent", "attention_first"] = "balanced"
    sort_by: Optional[str] = Field(default=None, max_length=80, description="Order the result by one field instead of the sort_mode ordering. One of activity, created, name, priority, severity, effort, due, or attr:<attribute key>. Items with no value for the field come last. The result's sortable_fields lists which fields apply to the items in view.")
    sort_dir: Literal["asc", "desc"] = "desc"
    include_edges: bool = True
    edge_types: Optional[List[str]] = None
    include_suggested: bool = True
    size_metric: Optional[Literal["effort", "priority", "severity", "degree"]] = None
    color_metric: Optional[Literal["work_state", "waiting_on_user", "entity_type", "severity", "priority"]] = "work_state"
    render_rules: List[GraphRenderRule] = Field(default_factory=list)
    limit: int = Field(default=150, ge=1, le=500)
    offset: int = Field(default=0, ge=0)


def _parse_utc_timestamp(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _collect_neighborhood_ids_locked(
    conn: Any,
    seed_ids: Sequence[str],
    *,
    max_hops: int,
    include_suggested: bool,
    max_nodes: int = 1500,
) -> Set[str]:
    """Bounded bidirectional 1..3 hop neighborhood traversal over active graph_edges."""
    visited: Set[str] = {str(s).strip() for s in seed_ids if str(s or "").strip()}
    if not visited:
        return set()
    frontier = set(visited)
    states = ("active", "suggested") if include_suggested else ("active",)
    st_ph = ",".join("?" for _ in states)

    for _ in range(max(1, min(int(max_hops), 3))):
        if not frontier or len(visited) >= max_nodes:
            break
        f_list = list(frontier)
        ph = ",".join("?" for _ in f_list)
        rows = conn.execute(
            f"""
            SELECT from_entity_id, to_entity_id
            FROM graph_edges
            WHERE (from_entity_id IN ({ph}) OR to_entity_id IN ({ph}))
              AND state IN ({st_ph})
            LIMIT 4000
            """,
            (*f_list, *f_list, *states),
        ).fetchall()
        next_frontier: Set[str] = set()
        for r in rows:
            for candidate in (str(r["from_entity_id"]), str(r["to_entity_id"])):
                if candidate not in visited:
                    visited.add(candidate)
                    next_frontier.add(candidate)
                    if len(visited) >= max_nodes:
                        break
            if len(visited) >= max_nodes:
                break
        frontier = next_frontier
    return visited


class GraphViewQueryEngine:
    """Evaluates GraphViewSpec deterministically and reports coverage warnings when entities lack requested grouping or sizing attributes."""

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path

    async def execute(self, spec: GraphViewSpec) -> Dict[str, Any]:
        return await asyncio.to_thread(self._execute_sync, spec)

    def _execute_sync(self, spec: GraphViewSpec) -> Dict[str, Any]:
        with get_sync_connection(self.db_path) as conn:
            saved_view_row = None
            if spec.saved_view_id:
                saved_view_row = conn.execute(
                    "SELECT * FROM graph_saved_views WHERE id = ?",
                    (spec.saved_view_id,),
                ).fetchone()

            clauses = ["e.status = 'active'"]
            params: List[Any] = []

            # Subgraph focal traversal (e.g. "Cloud First Constellation") and linked-entity intersection ("focused on Miriam").
            restricted_ids: Optional[Set[str]] = None
            focal_id = (spec.focus_entity_id or "").strip() or None
            if focal_id:
                restricted_ids = _collect_neighborhood_ids_locked(
                    conn,
                    [focal_id],
                    max_hops=spec.max_hops,
                    include_suggested=spec.include_suggested,
                )

            for linked_id in [str(x).strip() for x in (spec.filter_linked_entity_ids or []) if str(x or "").strip()]:
                linked_set = _collect_neighborhood_ids_locked(
                    conn,
                    [linked_id],
                    max_hops=spec.filter_linked_max_hops,
                    include_suggested=spec.include_suggested,
                )
                if restricted_ids is None:
                    restricted_ids = linked_set
                else:
                    restricted_ids = restricted_ids.intersection(linked_set)

            if restricted_ids is not None:
                if not restricted_ids:
                    type_defs, attr_defs = self._load_schema_metadata_locked(conn, spec.entity_types)
                    freshness = self._compute_freshness_locked(conn, spec, [], saved_view_row)
                    return {
                        "spec": spec.model_dump(),
                        "nodes": [],
                        "edges": [],
                        "groups": [],
                        "stats": {
                            "node_count": 0,
                            "total_matching_count": 0,
                            "offset": spec.offset,
                            "has_more": False,
                            "edge_count": 0,
                            "waiting_on_user_count": 0,
                            "waiting_on_user_total": 0,
                            "hidden_archived_count": 0,
                            "group_count": 0,
                        },
                        "coverage_warnings": [],
                        "sortable_fields": [],
                        "type_definitions": type_defs,
                        "attribute_definitions": attr_defs,
                        "freshness": freshness,
                    }
                r_list = sorted(restricted_ids)
                r_ph = ",".join("?" for _ in r_list)
                clauses.append(f"e.id IN ({r_ph})")
                params.extend(r_list)

            if spec.entity_types:
                ph = ",".join("?" for _ in spec.entity_types)
                if focal_id:
                    clauses.append(f"(e.entity_type IN ({ph}) OR e.id = ?)")
                    params.extend(spec.entity_types)
                    params.append(focal_id)
                else:
                    clauses.append(f"e.entity_type IN ({ph})")
                    params.extend(spec.entity_types)

            # An explicitly focused entity is always kept, the way it is for entity_types, so narrowing a solar system by state never empties it.
            if spec.work_states:
                ph = ",".join("?" for _ in spec.work_states)
                if focal_id:
                    clauses.append(f"(ws.work_state IN ({ph}) OR e.id = ?)")
                    params.extend(spec.work_states)
                    params.append(focal_id)
                else:
                    clauses.append(f"ws.work_state IN ({ph})")
                    params.extend(spec.work_states)

            if spec.active_within_days:
                cutoff = (datetime.now(timezone.utc) - timedelta(days=spec.active_within_days)).strftime("%Y-%m-%d %H:%M:%S")
                # datetime() puts every stored timestamp format, with or without a T and a zone, on one scale so the strings compare correctly.
                last_activity_sql = (
                    "MAX("
                    "COALESCE(datetime(e.updated_at), ''), "
                    "COALESCE(datetime(ot.last_turn_timestamp), ''), "
                    "COALESCE((SELECT datetime(st.last_turn_timestamp) FROM agent_tasks st WHERE e.source_table = 'agent_tasks' AND st.id = e.source_record_id), '')"
                    ")"
                )
                if focal_id:
                    clauses.append(f"({last_activity_sql} >= ? OR e.id = ?)")
                    params.extend([cutoff, focal_id])
                else:
                    clauses.append(f"{last_activity_sql} >= ?")
                    params.append(cutoff)

            if spec.hide_finished:
                finished_ph = ",".join("?" for _ in FINISHED_WORK_STATES)
                finished_clause = f"(ws.work_state IS NULL OR ws.work_state NOT IN ({finished_ph})"
                if spec.keep_finished_on_open_tasks:
                    finished_clause += (
                        " OR (ot.id IS NOT NULL AND ot.archived_at IS NULL"
                        " AND COALESCE(NULLIF(ot.latest_status, ''), ot.status, 'in_progress')"
                        " NOT IN ('completed', 'done', 'failed', 'canceled', 'archived'))"
                    )
                if focal_id:
                    clauses.append(finished_clause + " OR e.id = ?)")
                    params.extend(FINISHED_WORK_STATES)
                    params.append(focal_id)
                else:
                    clauses.append(finished_clause + ")")
                    params.extend(FINISHED_WORK_STATES)

            if spec.waiting_on_user_only:
                clauses.append("ws.waiting_on_user = 1")

            def _keep_focal(clause: str, *clause_params: Any) -> None:
                """Adds a clause, but never drops the focused item itself, matching the other filters."""
                if focal_id:
                    clauses.append(f"({clause} OR e.id = ?)")
                    params.extend(clause_params)
                    params.append(focal_id)
                else:
                    clauses.append(clause)
                    params.extend(clause_params)

            if spec.decision_pending_only:
                # Mirrors the node flag emitted below: an open decision on an item still waiting on the user, with no answer already sent.
                _keep_focal(
                    "(ws.work_state = 'waiting_user'"
                    " AND COALESCE(CASE WHEN json_valid(e.metadata_json) THEN json_extract(e.metadata_json, '$.decision_pending') END, 0) = 1"
                    " AND COALESCE(CASE WHEN json_valid(e.metadata_json) THEN json_extract(e.metadata_json, '$.pending_agent_action') END, 0) = 0"
                    " AND COALESCE(CASE WHEN json_valid(e.metadata_json) THEN json_extract(e.metadata_json, '$.decision_submitted') END, 0) = 0)"
                )
            if spec.min_priority is not None:
                _keep_focal("COALESCE(ws.priority_num, -1) >= ?", spec.min_priority)
            if spec.min_severity is not None:
                _keep_focal("COALESCE(ws.severity_num, -1) >= ?", spec.min_severity)

            if spec.search_query and spec.search_query.strip():
                like = f"%{spec.search_query.strip().lower()}%"
                clauses.append(
                    "("
                    "LOWER(e.display_name) LIKE ? "
                    "OR LOWER(COALESCE(e.summary, '')) LIKE ? "
                    "OR LOWER(COALESCE(e.canonical_key, '')) LIKE ? "
                    "OR LOWER(COALESCE(ot.title, ot.original_prompt, '')) LIKE ? "
                    "OR EXISTS (SELECT 1 FROM entity_aliases al WHERE al.entity_id = e.id AND al.alias_normalized LIKE ?)"
                    ")"
                )
                params.extend([like, like, like, like, like])

            filter_value_types = resolve_attribute_value_types(conn, (af.key for af in spec.attribute_filters))
            for af in spec.attribute_filters:
                sub_clause, sub_params = attribute_filter_clause(
                    key=af.key,
                    op=af.op,
                    value=af.value,
                    value_type=filter_value_types.get(af.key),
                    include_missing=af.include_missing,
                )
                clauses.append(sub_clause)
                params.extend(sub_params)

            for field_sql, field_params in field_filter_clauses(conn, spec.field_filters):
                _keep_focal(field_sql, *field_params)

            # Records owned by an archived task stay hidden unless the view opts in; an explicitly focused entity is always kept.
            hidden_archived_count = 0
            if not spec.include_archived_tasks:
                where_with_archived = " AND ".join(clauses)
                params_with_archived = list(params)
                if focal_id:
                    clauses.append("(ot.id IS NULL OR ot.archived_at IS NULL OR e.id = ?)")
                    params.append(focal_id)
                else:
                    clauses.append("(ot.id IS NULL OR ot.archived_at IS NULL)")

            where = " AND ".join(clauses)
            total_matching_row = conn.execute(
                f"""
                SELECT COUNT(*) AS cnt,
                       COALESCE(SUM(CASE WHEN ws.waiting_on_user = 1 THEN 1 ELSE 0 END), 0) AS waiting_cnt
                FROM graph_entities e
                LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
                LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                WHERE {where}
                """,
                tuple(params),
            ).fetchone()
            total_matching_count = int(total_matching_row["cnt"]) if total_matching_row else 0
            waiting_on_user_total = int(total_matching_row["waiting_cnt"]) if total_matching_row else 0
            sort_counts = collect_sort_counts(conn, where, params)
            if not spec.include_archived_tasks:
                with_archived_row = conn.execute(
                    f"""
                    SELECT COUNT(*) AS cnt
                    FROM graph_entities e
                    LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
                    LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                    WHERE {where_with_archived}
                    """,
                    tuple(params_with_archived),
                ).fetchone()
                with_archived_count = int(with_archived_row["cnt"]) if with_archived_row else 0
                hidden_archived_count = max(0, with_archived_count - total_matching_count)

            now_iso_cutoff = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
            overdue_rank_sql = (
                "CASE WHEN ws.due_at IS NOT NULL AND ws.due_at != '' AND ws.due_at < ? "
                "AND COALESCE(ws.work_state, '') NOT IN ('done', 'canceled', 'archived') THEN 1 ELSE 0 END"
            )
            custom_sort = build_sort_clause(spec.sort_by, spec.sort_dir)
            use_balanced = (
                custom_sort is None
                and spec.sort_mode == "balanced"
                and not spec.waiting_on_user_only
                and spec.group_by_mode in ("entity_type", "work_state")
            )
            if use_balanced:
                partition_expr = (
                    "COALESCE(ws.work_state, 'untracked')"
                    if spec.group_by_mode == "work_state"
                    else "e.entity_type"
                )
                rows = conn.execute(
                    f"""
                    WITH ranked AS (
                        SELECT e.*, ws.work_state, ws.waiting_on_user, ws.owner_session_id,
                               ws.severity_num, ws.priority_num, ws.effort_num, ws.due_at,
                               COALESCE(NULLIF(ot.title, ''), NULLIF(ot.original_prompt, '')) AS owner_task_title,
                               {overdue_rank_sql} AS is_overdue_rank,
                               ROW_NUMBER() OVER (
                                   PARTITION BY {partition_expr}
                                   ORDER BY COALESCE(ws.waiting_on_user, 0) DESC,
                                            {overdue_rank_sql} DESC,
                                            COALESCE(ws.priority_num, 0) DESC,
                                            e.updated_at DESC,
                                            e.id ASC
                               ) AS group_rn
                        FROM graph_entities e
                        LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
                        LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                        WHERE {where}
                    )
                    SELECT *
                    FROM ranked
                    ORDER BY group_rn ASC, COALESCE(waiting_on_user, 0) DESC, is_overdue_rank DESC, updated_at DESC, id ASC
                    LIMIT ? OFFSET ?
                    """,
                    (now_iso_cutoff, now_iso_cutoff, *params, spec.limit, spec.offset),
                ).fetchall()
            else:
                if custom_sort is not None:
                    rows = conn.execute(
                        f"""
                        SELECT e.*, ws.work_state, ws.waiting_on_user, ws.owner_session_id,
                               ws.severity_num, ws.priority_num, ws.effort_num, ws.due_at,
                               COALESCE(NULLIF(ot.title, ''), NULLIF(ot.original_prompt, '')) AS owner_task_title
                        FROM graph_entities e
                        LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
                        LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                        {custom_sort.joins_sql}
                        WHERE {where}
                        ORDER BY {custom_sort.order_sql}
                        LIMIT ? OFFSET ?
                        """,
                        (*params, *custom_sort.order_params, spec.limit, spec.offset),
                    ).fetchall()
                elif spec.sort_mode == "recent":
                    rows = conn.execute(
                        f"""
                        SELECT e.*, ws.work_state, ws.waiting_on_user, ws.owner_session_id,
                               ws.severity_num, ws.priority_num, ws.effort_num, ws.due_at,
                               COALESCE(NULLIF(ot.title, ''), NULLIF(ot.original_prompt, '')) AS owner_task_title
                        FROM graph_entities e
                        LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
                        LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                        WHERE {where}
                        ORDER BY e.updated_at DESC, e.id ASC
                        LIMIT ? OFFSET ?
                        """,
                        (*params, spec.limit, spec.offset),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        f"""
                        SELECT e.*, ws.work_state, ws.waiting_on_user, ws.owner_session_id,
                               ws.severity_num, ws.priority_num, ws.effort_num, ws.due_at,
                               COALESCE(NULLIF(ot.title, ''), NULLIF(ot.original_prompt, '')) AS owner_task_title
                        FROM graph_entities e
                        LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
                        LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                        WHERE {where}
                        ORDER BY COALESCE(ws.waiting_on_user, 0) DESC,
                                 {overdue_rank_sql} DESC,
                                 COALESCE(ws.priority_num, 0) DESC,
                                 e.updated_at DESC,
                                 e.id ASC
                        LIMIT ? OFFSET ?
                        """,
                        (*params, now_iso_cutoff, spec.limit, spec.offset),
                    ).fetchall()

            nodes: List[Dict[str, Any]] = []
            node_ids: List[str] = []
            for r in rows:
                node_ids.append(r["id"])
                # The same marks a link to this item carries, worked out in one place so the node and the link cannot disagree.
                state_flags = entity_state_flags(
                    r["entity_type"],
                    r["work_state"],
                    parse_metadata(r["metadata_json"] if "metadata_json" in r.keys() else None),
                )
                nodes.append(
                    {
                        "id": r["id"],
                        "entity_type": r["entity_type"],
                        "display_name": r["display_name"],
                        "canonical_key": r["canonical_key"],
                        "source_table": r["source_table"],
                        "source_record_id": r["source_record_id"],
                        "summary": r["summary"],
                        "work_state": r["work_state"],
                        "waiting_on_user": bool(r["waiting_on_user"]) if r["waiting_on_user"] is not None else False,
                        "pending_agent_action": state_flags["pending_agent_action"],
                        "paused": state_flags["paused"],
                        "unread": False,
                        "decision_staged": state_flags["decision_staged"],
                        "decision_pending": state_flags["decision_pending"],
                        "owner_session_id": r["owner_session_id"],
                        "owner_task_title": r["owner_task_title"],
                        "severity_num": r["severity_num"],
                        "priority_num": r["priority_num"],
                        "effort_num": r["effort_num"],
                        "due_at": r["due_at"],
                        "last_synced_at": r["last_synced_at"] if "last_synced_at" in r.keys() else None,
                        "last_activity_at": None,
                        "created_at": None,
                        "next_follow_up_at": None,
                        "open_url": r["open_url"] if "open_url" in r.keys() else None,
                        "attributes": {},
                        "group_keys": [],
                        "links": [],
                    }
                )

            if not node_ids:
                type_defs, attr_defs = self._load_schema_metadata_locked(conn, spec.entity_types)
                freshness = self._compute_freshness_locked(conn, spec, [], saved_view_row)
                return {
                    "spec": spec.model_dump(),
                    "nodes": [],
                    "edges": [],
                    "groups": [],
                    "stats": {
                        "node_count": 0,
                        "total_matching_count": total_matching_count,
                        "offset": spec.offset,
                        "has_more": False,
                        "edge_count": 0,
                        "waiting_on_user_count": 0,
                        "waiting_on_user_total": waiting_on_user_total,
                        "hidden_archived_count": hidden_archived_count,
                        "group_count": 0,
                    },
                    "coverage_warnings": [],
                    "sortable_fields": build_sortable_fields(
                        sort_counts, total_matching_count, {d["key"]: d["label"] for d in attr_defs}
                    ),
                    "type_definitions": type_defs,
                    "attribute_definitions": attr_defs,
                    "freshness": freshness,
                }

            node_by_id = {n["id"]: n for n in nodes}
            for entity_id, last_activity_at in load_last_activity(conn, node_ids).items():
                if entity_id in node_by_id:
                    node_by_id[entity_id]["last_activity_at"] = last_activity_at
            for entity_id, created_at in load_created_at(conn, node_ids).items():
                if entity_id in node_by_id:
                    node_by_id[entity_id]["created_at"] = created_at
            for entity_id in load_unread_node_ids(conn, nodes):
                node_by_id[entity_id]["unread"] = True
            for entity_id, next_follow_up_at in load_next_follow_ups(conn, node_ids).items():
                if entity_id in node_by_id:
                    node_by_id[entity_id]["next_follow_up_at"] = next_follow_up_at
            ph = ",".join("?" for _ in node_ids)
            attr_states = ("active", "suggested") if spec.include_suggested else ("active",)
            st_ph = ",".join("?" for _ in attr_states)
            for ar in conn.execute(
                f"SELECT * FROM entity_attributes WHERE entity_id IN ({ph}) AND state IN ({st_ph})",
                (*node_ids, *attr_states),
            ).fetchall():
                val = self._extract_attr_val(ar)
                node_by_id[ar["entity_id"]]["attributes"][ar["attr_key"]] = val

            edges: List[Dict[str, Any]] = []
            degree_map: Dict[str, int] = {nid: 0 for nid in node_ids}
            if spec.include_edges:
                edge_clauses = [f"(from_entity_id IN ({ph}) OR to_entity_id IN ({ph}))", f"state IN ({st_ph})"]
                edge_params: List[Any] = [*node_ids, *node_ids, *attr_states]
                if spec.edge_types:
                    et_ph = ",".join("?" for _ in spec.edge_types)
                    edge_clauses.append(f"edge_type IN ({et_ph})")
                    edge_params.extend(spec.edge_types)
                # Scale the edge budget with the page so larger pages do not lose links to busy hubs.
                edge_limit = min(4000, max(600, spec.limit * 8))
                raw_edges = conn.execute(
                    f"SELECT * FROM graph_edges WHERE {' AND '.join(edge_clauses)} ORDER BY updated_at DESC LIMIT ?",
                    (*edge_params, edge_limit),
                ).fetchall()
                external_neighbor_ids = set()
                for er in raw_edges:
                    if er["from_entity_id"] not in node_by_id:
                        external_neighbor_ids.add(er["from_entity_id"])
                    if er["to_entity_id"] not in node_by_id:
                        external_neighbor_ids.add(er["to_entity_id"])

                neighbor_lookup: Dict[str, Dict[str, Any]] = {
                    nid: {
                        "id": n["id"],
                        "entity_type": n["entity_type"],
                        "display_name": n["display_name"],
                        "source_record_id": n["source_record_id"],
                        "canonical_key": n["canonical_key"],
                        "owner_session_id": n["owner_session_id"],
                        "work_state": n["work_state"],
                        "waiting_on_user": n["waiting_on_user"],
                        "next_follow_up_at": n.get("next_follow_up_at"),
                        **{key: n.get(key) for key in LINK_STATE_KEYS},
                    }
                    for nid, n in node_by_id.items()
                }
                if external_neighbor_ids:
                    n_list = list(external_neighbor_ids)
                    n_ph = ",".join("?" for _ in n_list)
                    archived_neighbor_clause = (
                        "" if spec.include_archived_tasks else " AND (nt.id IS NULL OR nt.archived_at IS NULL)"
                    )
                    for nr in conn.execute(
                        f"""
                        SELECT ge.id, ge.entity_type, ge.display_name, ge.source_table, ge.source_record_id,
                               ge.canonical_key, ge.metadata_json, ws.owner_session_id, ws.work_state, ws.waiting_on_user
                        FROM graph_entities ge
                        LEFT JOIN entity_work_state ws ON ws.entity_id = ge.id
                        LEFT JOIN agent_tasks nt ON nt.id = ws.owner_session_id
                        WHERE ge.id IN ({n_ph}) AND ge.status = 'active'{archived_neighbor_clause}
                        """,
                        tuple(n_list),
                    ).fetchall():
                        neighbor_lookup[nr["id"]] = dict(nr)
                    # A task the view did not return itself (a filter excluded it) is still drawn from the link, so its follow-up clock has to come along with the link.
                    for entity_id, next_follow_up_at in load_next_follow_ups(conn, list(external_neighbor_ids)).items():
                        if entity_id in neighbor_lookup:
                            neighbor_lookup[entity_id]["next_follow_up_at"] = next_follow_up_at
                    # The same goes for an item drawn only from a link, such as a checklist item seen from its task: its open decision, staged answer, sent answer, pause and unread dot come along with the link.
                    attach_link_state(conn, {entity_id: neighbor_lookup[entity_id] for entity_id in external_neighbor_ids if entity_id in neighbor_lookup and entity_id not in node_by_id})

                for er in raw_edges:
                    from_id = er["from_entity_id"]
                    to_id = er["to_entity_id"]
                    if from_id not in neighbor_lookup or to_id not in neighbor_lookup:
                        continue
                    edge_record_backed = is_record_backed_edge(
                        edge_type=er["edge_type"],
                        role=er["role"],
                        origin=er["origin"],
                        from_entity_type=neighbor_lookup[from_id]["entity_type"],
                        to_entity_type=neighbor_lookup[to_id]["entity_type"],
                    )
                    edges.append(
                        {
                            "id": er["id"],
                            "from_entity_id": from_id,
                            "to_entity_id": to_id,
                            "edge_type": er["edge_type"],
                            "role": er["role"],
                            "state": er["state"],
                            "origin": er["origin"],
                            "record_backed": edge_record_backed,
                            "reason": er["reason"],
                        }
                    )
                    if from_id in degree_map:
                        degree_map[from_id] += 1
                        target = neighbor_lookup.get(to_id)
                        if target:
                            node_by_id[from_id]["links"].append(
                                {
                                    "edge_id": er["id"],
                                    "edge_type": er["edge_type"],
                                    "direction": "outgoing",
                                    "state": er["state"],
                                    "entity_id": target["id"],
                                    "entity_type": target["entity_type"],
                                    "display_name": target["display_name"],
                                    "source_record_id": target.get("source_record_id"),
                                    "canonical_key": target.get("canonical_key"),
                                    "owner_session_id": target.get("owner_session_id"),
                                    "work_state": target.get("work_state"),
                                    "waiting_on_user": bool(target.get("waiting_on_user")),
                                    "reason": er["reason"],
                                    "record_backed": edge_record_backed,
                                    **follow_up_field(target),
                                    **link_state_fields(target),
                                }
                            )
                    if to_id in degree_map:
                        degree_map[to_id] += 1
                        source = neighbor_lookup.get(from_id)
                        if source:
                            node_by_id[to_id]["links"].append(
                                {
                                    "edge_id": er["id"],
                                    "edge_type": er["edge_type"],
                                    "direction": "incoming",
                                    "state": er["state"],
                                    "entity_id": source["id"],
                                    "entity_type": source["entity_type"],
                                    "display_name": source["display_name"],
                                    "source_record_id": source.get("source_record_id"),
                                    "canonical_key": source.get("canonical_key"),
                                    "owner_session_id": source.get("owner_session_id"),
                                    "work_state": source.get("work_state"),
                                    "waiting_on_user": bool(source.get("waiting_on_user")),
                                    "reason": er["reason"],
                                    "record_backed": edge_record_backed,
                                    **follow_up_field(source),
                                    **link_state_fields(source),
                                }
                            )

            groups_map: Dict[str, Dict[str, Any]] = {}
            coverage_warnings: List[str] = []
            if spec.sort_by and custom_sort is None:
                coverage_warnings.append(f"Sort field '{spec.sort_by}' is not available and was ignored.")
            untagged_group_count = 0

            ref_targets: Dict[str, List[Dict[str, str]]] = {}
            if spec.group_by_mode == "entity_ref" and spec.group_by:
                ref_rows = conn.execute(
                    f"""
                    SELECT e.from_entity_id, t.id AS target_id, t.display_name AS target_name
                    FROM graph_edges e
                    JOIN graph_entities t ON t.id = e.to_entity_id
                    WHERE e.from_entity_id IN ({ph})
                      AND e.edge_type = 'belongs_to'
                      AND (e.role = ? OR t.entity_type = ?)
                      AND e.state = 'active' AND t.status = 'active'
                    """,
                    (*node_ids, spec.group_by, spec.group_by),
                ).fetchall()
                for rr in ref_rows:
                    ref_targets.setdefault(rr["from_entity_id"], []).append(
                        {"id": rr["target_id"], "label": rr["target_name"]}
                    )

            # Compute view-derived metrics (hop_distance from focus_entity_id, has_local_work_links, is_overdue, is_stale_external) for declarative render_rules.
            now_utc = datetime.now(timezone.utc)
            stale_hours = int(saved_view_row["stale_after_hours"] or 24) if saved_view_row is not None else 24
            stale_cutoff = now_utc - timedelta(hours=stale_hours)
            local_work_types = {"agent_task", "checklist_item", "todo"}

            hop_map: Dict[str, int] = {}
            if spec.focus_entity_id and spec.focus_entity_id in node_by_id:
                adj: Dict[str, List[str]] = {}
                for e in edges:
                    a, b = e["from_entity_id"], e["to_entity_id"]
                    adj.setdefault(a, []).append(b)
                    adj.setdefault(b, []).append(a)
                hop_map[spec.focus_entity_id] = 0
                frontier_ids = [spec.focus_entity_id]
                while frontier_ids:
                    curr = frontier_ids.pop(0)
                    curr_d = hop_map[curr]
                    if curr_d >= 5:
                        continue
                    for nb in adj.get(curr, ()):
                        if nb not in hop_map:
                            hop_map[nb] = curr_d + 1
                            frontier_ids.append(nb)

            for node in nodes:
                node["degree"] = degree_map.get(node["id"], 0)
                node["hop_distance"] = hop_map.get(node["id"])
                node["has_local_work_links"] = any(
                    lnk.get("entity_type") in local_work_types for lnk in (node.get("links") or [])
                )
                due_dt = _parse_utc_timestamp(node.get("due_at"))
                node["is_overdue"] = bool(
                    due_dt is not None
                    and due_dt < now_utc
                    and node.get("work_state") not in ("done", "canceled", "archived")
                )
                synced_dt = _parse_utc_timestamp(node.get("last_synced_at"))
                node["is_stale_external"] = bool(
                    node.get("entity_type") == "external_record"
                    and (synced_dt is None or synced_dt < stale_cutoff)
                )
                assigned_groups: List[Dict[str, str]] = []
                if spec.group_by_mode == "entity_ref" and spec.group_by:
                    assigned_groups = ref_targets.get(node["id"], [])
                    if not assigned_groups:
                        untagged_group_count += 1
                        assigned_groups = [{"id": "__unassigned__", "label": f"Unassigned ({spec.group_by})"}]
                elif spec.group_by_mode == "attribute" and spec.group_by:
                    val = node["attributes"].get(spec.group_by)
                    if val is None or val == "":
                        untagged_group_count += 1
                        assigned_groups = [{"id": "__unassigned__", "label": f"Missing {spec.group_by}"}]
                    else:
                        assigned_groups = [{"id": str(val), "label": str(val)}]
                elif spec.group_by_mode == "work_state":
                    ws_label = node["work_state"] or "untracked"
                    assigned_groups = [{"id": ws_label, "label": ws_label}]
                else:
                    assigned_groups = [{"id": node["entity_type"], "label": node["entity_type"]}]

                for grp in assigned_groups:
                    node["group_keys"].append(grp["id"])
                    bucket = groups_map.setdefault(
                        grp["id"],
                        {
                            "group_id": grp["id"],
                            "label": grp["label"],
                            "node_ids": [],
                            "open_count": 0,
                            "done_count": 0,
                            "waiting_on_user_count": 0,
                            "total_effort": 0.0,
                        },
                    )
                    bucket["node_ids"].append(node["id"])
                    if node["work_state"] in ("done", "canceled", "archived"):
                        bucket["done_count"] += 1
                    else:
                        bucket["open_count"] += 1
                    if node["waiting_on_user"]:
                        bucket["waiting_on_user_count"] += 1
                    if node["effort_num"]:
                        bucket["total_effort"] += float(node["effort_num"])

            if untagged_group_count > 0 and spec.group_by:
                coverage_warnings.append(
                    f"{untagged_group_count} of {len(nodes)} items are missing '{spec.group_by}' and were placed in Unassigned."
                )

            if spec.size_metric in ("effort", "priority", "severity"):
                metric_col = f"{spec.size_metric}_num"
                missing_metric = sum(1 for n in nodes if n.get(metric_col) is None)
                if missing_metric > 0:
                    coverage_warnings.append(
                        f"{missing_metric} of {len(nodes)} items do not have '{spec.size_metric}' set."
                    )

            groups = sorted(groups_map.values(), key=lambda g: (g["group_id"] == "__unassigned__", -g["open_count"], g["label"]))
            waiting_total = sum(1 for n in nodes if n["waiting_on_user"])
            observed_types = sorted({*(spec.entity_types or []), *(n["entity_type"] for n in nodes)})
            type_defs, attr_defs = self._load_schema_metadata_locked(conn, observed_types)
            freshness = self._compute_freshness_locked(conn, spec, nodes, saved_view_row)
            return {
                "spec": spec.model_dump(),
                "nodes": nodes,
                "edges": edges,
                "groups": groups,
                "stats": {
                    "node_count": len(nodes),
                    "total_matching_count": total_matching_count,
                    "offset": spec.offset,
                    "has_more": (spec.offset + len(nodes)) < total_matching_count,
                    "edge_count": len(edges),
                    "waiting_on_user_count": waiting_total,
                    "waiting_on_user_total": waiting_on_user_total,
                    "hidden_archived_count": hidden_archived_count,
                    "group_count": len(groups),
                },
                "coverage_warnings": coverage_warnings,
                "sortable_fields": build_sortable_fields(
                    sort_counts, total_matching_count, {d["key"]: d["label"] for d in attr_defs}
                ),
                "type_definitions": type_defs,
                "attribute_definitions": attr_defs,
                "freshness": freshness,
            }

    @staticmethod
    def _load_schema_metadata_locked(
        conn: Any, entity_types: Sequence[str]
    ) -> tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        type_defs: List[Dict[str, Any]] = []
        attr_defs: List[Dict[str, Any]] = []
        t_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entity_type_definitions'"
        ).fetchone()
        if t_exists:
            for r in conn.execute(
                "SELECT * FROM entity_type_definitions WHERE status = 'active' ORDER BY is_builtin DESC, label ASC"
            ).fetchall():
                item = dict(r)
                item["is_hub"] = bool(item["is_hub"])
                item["is_builtin"] = bool(item["is_builtin"])
                type_defs.append(item)

        clean_types = [t for t in entity_types if t]
        if clean_types:
            ph = ",".join("?" for _ in clean_types)
            rows = conn.execute(
                f"""
                SELECT * FROM attribute_definitions
                WHERE entity_type IS NULL OR entity_type IN ({ph})
                ORDER BY is_builtin DESC, COALESCE(entity_type, ''), key ASC
                """,
                tuple(clean_types),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM attribute_definitions ORDER BY is_builtin DESC, COALESCE(entity_type, ''), key ASC"
            ).fetchall()
        for r in rows:
            item = dict(r)
            item["enum_values"] = json.loads(item.pop("enum_values_json")) if item["enum_values_json"] else None
            item["is_builtin"] = bool(item["is_builtin"])
            item["ui_editable"] = bool(item["ui_editable"])
            item["ui_filterable"] = bool(item["ui_filterable"])
            attr_defs.append(item)
        return type_defs, attr_defs

    @staticmethod
    def _compute_freshness_locked(
        conn: Any,
        spec: GraphViewSpec,
        nodes: List[Dict[str, Any]],
        saved_view_row: Any,
    ) -> Dict[str, Any]:
        """Compute three-tier freshness: live_local | local_derived | external."""
        now_utc = datetime.now(timezone.utc)
        refresh_kind = str(saved_view_row["refresh_kind"] or "none") if saved_view_row is not None else "none"
        stale_after_hours = int(saved_view_row["stale_after_hours"] or 24) if saved_view_row is not None else 24
        last_refreshed_at = saved_view_row["last_refreshed_at"] if saved_view_row is not None else None
        has_recipe = bool(saved_view_row and saved_view_row["refresh_recipe_json"])
        cutoff = now_utc - timedelta(hours=stale_after_hours)

        ext_nodes = [n for n in nodes if n.get("entity_type") == "external_record"]
        synced_stamps: List[tuple[datetime, str]] = []
        stale_count = 0
        for en in ext_nodes:
            raw_stamp = en.get("last_synced_at")
            dt = _parse_utc_timestamp(raw_stamp)
            if dt is not None:
                synced_stamps.append((dt, str(raw_stamp)))
                if dt < cutoff:
                    stale_count += 1
            elif refresh_kind == "external_sync":
                stale_count += 1

        synced_stamps.sort(key=lambda pair: pair[0])
        oldest_synced_at = synced_stamps[0][1] if synced_stamps else None
        newest_synced_at = synced_stamps[-1][1] if synced_stamps else None

        if ext_nodes or refresh_kind == "external_sync":
            last_ref_dt = _parse_utc_timestamp(last_refreshed_at)
            is_stale = stale_count > 0 or (
                not ext_nodes and last_ref_dt is not None and last_ref_dt < cutoff
            )
            age_hours: Optional[float] = None
            ref_dt = synced_stamps[0][0] if synced_stamps else last_ref_dt
            if ref_dt is not None:
                age_hours = round(max(0.0, (now_utc - ref_dt).total_seconds() / 3600.0), 1)
            return {
                "tier": "external",
                "external_node_count": len(ext_nodes),
                "oldest_synced_at": oldest_synced_at,
                "newest_synced_at": newest_synced_at,
                "last_refreshed_at": last_refreshed_at,
                "stale_after_hours": stale_after_hours,
                "stale_count": stale_count,
                "age_hours": age_hours,
                "is_stale": is_stale,
                "newer_local_changes_count": 0,
                "needs_sweep_offer": False,
                "refresh_recipe_available": has_recipe,
            }

        if refresh_kind == "local_derived":
            newer_local_changes = 0
            if last_refreshed_at:
                node_id_set = {n["id"] for n in nodes}
                clauses = ["status = 'active'", "entity_type != 'external_record'", "(created_at > ? OR updated_at > ?)"]
                params: List[Any] = [last_refreshed_at, last_refreshed_at]
                if spec.entity_types:
                    ph = ",".join("?" for _ in spec.entity_types)
                    clauses.append(f"entity_type IN ({ph})")
                    params.extend(spec.entity_types)
                if node_id_set:
                    n_ph = ",".join("?" for _ in node_id_set)
                    clauses.append(f"id NOT IN ({n_ph})")
                    params.extend(sorted(node_id_set))
                cnt_row = conn.execute(
                    f"SELECT COUNT(*) AS cnt FROM graph_entities WHERE {' AND '.join(clauses)}",
                    tuple(params),
                ).fetchone()
                newer_local_changes = int(cnt_row["cnt"]) if cnt_row else 0
            return {
                "tier": "local_derived",
                "external_node_count": 0,
                "oldest_synced_at": None,
                "newest_synced_at": None,
                "last_refreshed_at": last_refreshed_at,
                "stale_after_hours": stale_after_hours,
                "stale_count": 0,
                "age_hours": None,
                "is_stale": False,
                "newer_local_changes_count": newer_local_changes,
                "needs_sweep_offer": newer_local_changes > 0,
                "refresh_recipe_available": has_recipe,
            }

        return {
            "tier": "live_local",
            "external_node_count": 0,
            "oldest_synced_at": None,
            "newest_synced_at": None,
            "last_refreshed_at": last_refreshed_at,
            "stale_after_hours": stale_after_hours,
            "stale_count": 0,
            "age_hours": None,
            "is_stale": False,
            "newer_local_changes_count": 0,
            "needs_sweep_offer": False,
            "refresh_recipe_available": has_recipe,
        }

    @staticmethod
    def _extract_attr_val(row: Any) -> Any:
        vtype = row["value_type"]
        if vtype in ("text", "enum", "entity_ref"):
            return row["text_value"]
        if vtype == "number":
            return row["num_value"]
        if vtype == "date":
            return row["date_value"]
        if vtype == "boolean":
            return bool(row["bool_value"]) if row["bool_value"] is not None else None
        return json.loads(row["json_value"]) if row["json_value"] else None
