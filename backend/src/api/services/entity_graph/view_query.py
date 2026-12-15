"""Declarative GraphViewSpec query and aggregation engine backing both 2D/table validation lenses and future 3D constellation renderers."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import json
from typing import Any, Dict, List, Literal, Optional, Sequence, Set

from pydantic import BaseModel, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)


class AttributeFilter(BaseModel):
    key: str
    op: Literal["eq", "neq", "in", "gt", "gte", "lt", "lte", "contains"] = "eq"
    value: Any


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
    overdue: Optional[bool] = None
    priority_gte: Optional[int] = None
    severity_gte: Optional[int] = None
    effort_gte: Optional[float] = None
    attribute_matches: List[RenderAttributePredicate] = Field(default_factory=list)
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


class GraphViewSpec(BaseModel):
    """Declarative view specification evaluated deterministically against SQLite entity graph tables."""

    version: int = 2
    title: str = "Untitled View"
    layout: Literal["grouped_cards", "table", "force_2d", "constellation_3d"] = "grouped_cards"
    entity_types: List[str] = Field(
        default_factory=lambda: ["agent_task", "checklist_item", "todo", "meeting"]
    )
    work_states: Optional[List[str]] = None
    waiting_on_user_only: bool = False
    search_query: Optional[str] = None
    attribute_filters: List[AttributeFilter] = Field(default_factory=list)
    focus_entity_id: Optional[str] = None
    max_hops: int = Field(default=2, ge=1, le=3)
    filter_linked_entity_ids: List[str] = Field(default_factory=list)
    filter_linked_max_hops: int = Field(default=1, ge=1, le=2)
    columns: Optional[List[str]] = None
    saved_view_id: Optional[str] = None
    group_by: Optional[str] = None
    group_by_mode: Literal["entity_ref", "attribute", "entity_type", "work_state"] = "entity_type"
    sort_mode: Literal["balanced", "recent", "attention_first"] = "balanced"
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
                            "group_count": 0,
                        },
                        "coverage_warnings": [],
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

            if spec.work_states:
                ph = ",".join("?" for _ in spec.work_states)
                clauses.append(f"ws.work_state IN ({ph})")
                params.extend(spec.work_states)

            if spec.waiting_on_user_only:
                clauses.append("ws.waiting_on_user = 1")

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

            for af in spec.attribute_filters:
                sub_clause, sub_params = self._build_attr_filter_sql(af)
                clauses.append(sub_clause)
                params.extend(sub_params)

            where = " AND ".join(clauses)
            total_matching_row = conn.execute(
                f"""
                SELECT COUNT(*) AS cnt
                FROM graph_entities e
                LEFT JOIN entity_work_state ws ON ws.entity_id = e.id
                LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                WHERE {where}
                """,
                tuple(params),
            ).fetchone()
            total_matching_count = int(total_matching_row["cnt"]) if total_matching_row else 0

            now_iso_cutoff = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
            overdue_rank_sql = (
                "CASE WHEN ws.due_at IS NOT NULL AND ws.due_at != '' AND ws.due_at < ? "
                "AND COALESCE(ws.work_state, '') NOT IN ('done', 'canceled', 'archived') THEN 1 ELSE 0 END"
            )
            use_balanced = (
                spec.sort_mode == "balanced"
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
                if spec.sort_mode == "recent":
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
                        "owner_session_id": r["owner_session_id"],
                        "owner_task_title": r["owner_task_title"],
                        "severity_num": r["severity_num"],
                        "priority_num": r["priority_num"],
                        "effort_num": r["effort_num"],
                        "due_at": r["due_at"],
                        "last_synced_at": r["last_synced_at"] if "last_synced_at" in r.keys() else None,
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
                        "group_count": 0,
                    },
                    "coverage_warnings": [],
                    "type_definitions": type_defs,
                    "attribute_definitions": attr_defs,
                    "freshness": freshness,
                }

            node_by_id = {n["id"]: n for n in nodes}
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
                raw_edges = conn.execute(
                    f"SELECT * FROM graph_edges WHERE {' AND '.join(edge_clauses)} ORDER BY updated_at DESC LIMIT 600",
                    tuple(edge_params),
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
                    }
                    for nid, n in node_by_id.items()
                }
                if external_neighbor_ids:
                    n_list = list(external_neighbor_ids)
                    n_ph = ",".join("?" for _ in n_list)
                    for nr in conn.execute(
                        f"""
                        SELECT ge.id, ge.entity_type, ge.display_name, ge.source_record_id,
                               ge.canonical_key, ws.owner_session_id
                        FROM graph_entities ge
                        LEFT JOIN entity_work_state ws ON ws.entity_id = ge.id
                        WHERE ge.id IN ({n_ph}) AND ge.status = 'active'
                        """,
                        tuple(n_list),
                    ).fetchall():
                        neighbor_lookup[nr["id"]] = dict(nr)

                for er in raw_edges:
                    from_id = er["from_entity_id"]
                    to_id = er["to_entity_id"]
                    edges.append(
                        {
                            "id": er["id"],
                            "from_entity_id": from_id,
                            "to_entity_id": to_id,
                            "edge_type": er["edge_type"],
                            "role": er["role"],
                            "state": er["state"],
                            "origin": er["origin"],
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
                                    "reason": er["reason"],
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
                                    "reason": er["reason"],
                                }
                            )

            groups_map: Dict[str, Dict[str, Any]] = {}
            coverage_warnings: List[str] = []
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
                    "group_count": len(groups),
                },
                "coverage_warnings": coverage_warnings,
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

    @staticmethod
    def _build_attr_filter_sql(af: AttributeFilter) -> tuple[str, List[Any]]:
        if af.op == "in" and isinstance(af.value, list) and af.value:
            ph = ",".join("?" for _ in af.value)
            return (
                f"EXISTS (SELECT 1 FROM entity_attributes a WHERE a.entity_id = e.id AND a.attr_key = ? AND a.state = 'active' AND a.text_value IN ({ph}))",
                [af.key, *[str(v) for v in af.value]],
            )
        if af.op in ("gt", "gte", "lt", "lte"):
            sql_op = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[af.op]
            if isinstance(af.value, (int, float)):
                return (
                    f"EXISTS (SELECT 1 FROM entity_attributes a WHERE a.entity_id = e.id AND a.attr_key = ? AND a.state = 'active' AND a.num_value {sql_op} ?)",
                    [af.key, float(af.value)],
                )
            return (
                f"EXISTS (SELECT 1 FROM entity_attributes a WHERE a.entity_id = e.id AND a.attr_key = ? AND a.state = 'active' AND a.date_value {sql_op} ?)",
                [af.key, str(af.value)],
            )
        if af.op == "contains":
            return (
                "EXISTS (SELECT 1 FROM entity_attributes a WHERE a.entity_id = e.id AND a.attr_key = ? AND a.state = 'active' AND LOWER(a.text_value) LIKE ?)",
                [af.key, f"%{str(af.value).lower()}%"],
            )
        cmp_op = "!=" if af.op == "neq" else "="
        return (
            f"EXISTS (SELECT 1 FROM entity_attributes a WHERE a.entity_id = e.id AND a.attr_key = ? AND a.state = 'active' AND a.text_value {cmp_op} ?)",
            [af.key, str(af.value)],
        )
