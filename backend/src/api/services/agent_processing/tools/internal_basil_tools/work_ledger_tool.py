"""Core agent tool (`work_ledger`) for cross-session shared work discovery, extensible entity types & attributes, graph-only external projections, saved views, live Constellation steering, passive annotations, and handoff proposals."""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Literal, Optional

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    EntityGraphPermissionError,
)
from api.core.models.reasoning.model_runtime_profile import select_description_for_profile
from api.core.utc_time import utc_now_naive_iso_z

logger = logging.getLogger(__name__)

MAX_EXTERNAL_RECORDS_PER_CALL = 30
GRAPH_VIEW_STEERED_EVENT = "graph_view_steered"

SLIM_DESCRIPTION = (
    "Coordinate shared work and manage extensible Graph Entities, Constellations, and trackers. "
    "Actions: find_related_work, list_schema (inspect active entity types & attributes), "
    "define_entity_type (register a custom type like client, account, project, vendor, deal), "
    "define_attribute (declare a type-scoped column or entity_ref), "
    "bulk_upsert_entities (create/resolve up to 100 entities with aliases, attributes, and links in one call), "
    "sweep_entity_links (scan local tasks, turns, checklists, to-dos, meetings, and conversations for an entity and link matches with model-judged confidence), "
    "upsert_external_record (project up to 30 Gmail/Linear/Slack/Salesforce items with last_synced_at & links), "
    "link (resolve/create entities and link them), set_attribute, annotate, propose_handoff, "
    "query_view, save_view (save/pin a Constellation or tracker with refresh_recipe & render_rules), "
    "steer_view (update the active Pensieve view live for the user, including declarative render_rules), "
    "propose_delegation (offer the user a one-click agent for work the view cannot do), "
    "draft_reply (draft an answer to a waiting agent task or checklist item for the user to edit and send)."
)

_FULL_DESCRIPTION = """Shared Work Ledger and Extensible Global Entity Graph tool.

Use this tool to coordinate work across sessions, build Day-1 Constellations from local history or connected systems, create extensible multi-entity trackers (e.g., Clients <-> Projects <-> Deliverables), and steer the user's active Pensieve view live.

Write & schema policy:
- Check `list_schema` before minting a new custom entity type so you reuse existing types cleanly when appropriate.
- When a user asks to see or graph everything related to a client, project, initiative, or concept that does not yet exist or is sparsely linked, do NOT manually link dozens of records one by one: check `list_schema`, reuse or define an appropriate hub type, create/resolve the entity, call `sweep_entity_links` once (passing the entity ID plus optional alias `terms`), and then `steer_view` (and `save_view` with `refresh_kind='local_derived'` if they want to keep it).
- Custom attributes must be declared with `define_attribute` (scoped to `entity_type`) before agents write them via `set_attribute`.
- Use `bulk_upsert_entities` (up to 100 items per call) instead of repeated individual `link` calls when creating many entities at once.
- `upsert_external_record` projects read-only external items (Gmail threads, Linear issues, Slack threads, Salesforce records) into `graph_entities` with explicit `last_synced_at` timestamps (capped at 30 items per call; prioritize open/active items; never writes back to external systems).
- Conceptual links (`belongs_to`, `about`, `relates_to`, `derived_from`, `touches`) and attributes activate immediately as `agent_auto` with one-click user Undo. Pass `suggested=true` when uncertain.
- User-authored links and attributes (`last_actor == 'user'`) are protected and cannot be overwritten by an agent.
- Never mutate another session's checklist status directly; use `annotate` or `propose_handoff`.
- Declarative `render_rules` on `view_spec` (in `steer_view`, `save_view`, or `query_view`) let you style nodes dynamically based on entity fields (`entity_types`, `work_states`, `waiting_on_user`, `decision_pending`, `overdue`, `priority_gte`, `severity_gte`, `effort_gte`, `attribute_matches`, `field_matches` for the same field conditions as `field_filters`, so a rule can style items by activity, created, due, or any field) or view-derived context (`hop_distance_eq`, `hop_distance_lte`, `degree_gte`, `has_local_work_links`, `is_stale_external`, `linked_to_entity_ids`), setting `style: { color: 'danger|warning|success|primary|secondary|muted', glow: 'none|soft|pulse', scale: 0.6..2.0, opacity: 0.15..1.0, ring_override: 1|2|3 }` plus a short `label` that automatically appears in the Map Key. By default the Constellation draws the attention ring only on items that have an open structured decision for the user (`decision_pending`) and on other items waiting on the user, such as an agent task waiting for approval; priority and severity do not ring by default. When the user wants a ring for any other condition, such as priority 3 or above, add a rule whose `when` describes it (for example `{ priority_gte: 3 }`) and whose `style` sets `glow: 'soft'` (or `'pulse'` for an urgent ring); `glow` is what draws the ring, while `ring_override` only moves the item to a different orbit.

Actions:
- find_related_work: pass `external_refs`, `entity_ids`, or `query`.
- list_schema: inspect active `entity_types` and `attribute_definitions` (optionally filtered by `entity_type`).
- define_entity_type: register `type_key`, `label`, `plural_label?`, `description?`, `icon_hint?`, `is_hub?`, `default_layout?`.
- define_attribute: declare `entity_type?`, `attr_key`, `label`, `value_type` (`text|number|enum|date|boolean|entity_ref|json`), `enum_values?`, `target_entity_type?`, `description?`.
- bulk_upsert_entities: pass `entities` (list of up to 100 dicts with `entity_type`, `display_name`, optional `canonical_key`, `summary`, `aliases`, `attributes`, `link_to_entity_ids`, `edge_type`, `role`).
- sweep_entity_links: pass `target_entity_id` (or `to_entity_type` + `to_name` to create/resolve first), optional `terms` (alias list), `edge_type?`, `include_turn_content?`, `max_candidates?` (up to 150). Scans local tasks/turns/checklists/to-dos/meetings/conversations and links matches with model-judged confidence (>=0.80 active, 0.55-0.79 suggested).
- upsert_external_record: pass `external_records` (list of up to 30 dicts with `source_system`, `ref_kind`, `external_id`, `display_name`, optional `source_scope`, `summary`, `open_url`, `work_state`, `waiting_on_user`, `priority`, `severity`, `due_at`, `link_to_entity_ids`, `edge_type`, `role`).
- link: resolve or create `from` (defaults to current task chain) and `to` entities and link with `edge_type`.
- set_attribute: set `attr_key` and `value` on `target_entity_id` (defaults to current task chain).
- annotate: attach a passive `note` onto `target_entity_id`.
- propose_handoff: propose `handoff`, `merge`, or `supersede` targeting `target_entity_id`.
- query_view: run a declarative `view_spec` dict and return `{ nodes, edges, groups, stats, freshness }`.
- save_view: save/pin a Constellation or tracker with `view_name`, `view_spec`, `pinned?`, `refresh_recipe?`, `refresh_kind?` (`none|local_derived|external_sync`), `stale_after_hours?`, `view_id?`.
- steer_view: apply `view_spec` (including optional `render_rules`; filters such as `work_states`, `hide_finished`, `active_within_days` for recent activity, `field_filters` for a condition on any field (each is `{ field, op, value }` with `field` one of `activity`, `created`, `name`, `priority`, `severity`, `effort`, `due`, or `attr:<attribute key>`, and `op` one of `eq`, `neq`, `in`, `gt`, `gte`, `lt`, `lte`, `contains`, `missing`, `exists`, or for date fields `older_than_days` and `within_days`; for example items with no activity in the last two months are `{ field: 'activity', op: 'older_than_days', value: 60 }`), `attribute_filters` for the fields a user defined, `min_priority` and `min_severity` thresholds, `decision_pending_only` for open decisions, `sort_by` with `sort_dir` to order by one field such as `activity`, `created`, `priority`, or `attr:<attribute key>`, and `keep_finished_on_open_tasks` with `hide_finished` to keep finished items that belong to still-open tasks) live to the user's open Pensieve surface (`surface_instance_id` auto-filled from surface context if omitted) with a concise `reason` summary.
- propose_delegation: show the user a card offering to start an agent. Pass a complete, self-contained `delegation_prompt` (up to 8000 characters) and a one-sentence `reason`. Nothing runs until the user presses Start.
- draft_reply: show the user an editable draft answer for a waiting item. Pass `target_entity_id` (an agent_task or checklist_item entity), `draft_text` (up to 4000 characters), and an optional `reason`. The user edits and sends it; never send a reply yourself.
"""


class WorkLedgerInput(BaseModel):
    action: Literal[
        "find_related_work",
        "list_schema",
        "define_entity_type",
        "define_attribute",
        "bulk_upsert_entities",
        "sweep_entity_links",
        "upsert_external_record",
        "link",
        "set_attribute",
        "annotate",
        "propose_handoff",
        "query_view",
        "save_view",
        "steer_view",
        "propose_delegation",
        "draft_reply",
    ] = Field(description="Shared work ledger / entity graph operation to execute.")
    query: Optional[str] = Field(default=None, description="Search term for conceptual entities or related work.")
    external_refs: Optional[List[Dict[str, str]]] = Field(
        default=None,
        description="External record anchors like [{source_system:'gmail', ref_kind:'thread', external_id:'...'}].",
    )
    external_records: Optional[List[Dict[str, Any]]] = Field(
        default=None,
        description="Batch of up to 30 external record projections to upsert into graph_entities.",
    )
    entities: Optional[List[Dict[str, Any]]] = Field(
        default=None,
        description="Batch of up to 100 entities to create/resolve via bulk_upsert_entities.",
    )
    terms: Optional[List[str]] = Field(
        default=None,
        description="Optional alias or search terms for sweep_entity_links.",
    )
    include_turn_content: bool = Field(
        default=True,
        description="Whether sweep_entity_links scans turn-level task and conversation text in addition to titles/summaries.",
    )
    max_candidates: int = Field(
        default=120,
        ge=1,
        le=150,
        description="Maximum local candidate records to inspect during sweep_entity_links.",
    )
    entity_ids: Optional[List[str]] = Field(default=None, description="Known graph entity IDs to inspect.")
    entity_type: Optional[str] = Field(default=None, description="Entity type key for list_schema or define_attribute.")
    type_key: Optional[str] = Field(default=None, description="snake_case key for define_entity_type (e.g. account, vendor, deal).")
    label: Optional[str] = Field(default=None, description="Human-readable label for define_entity_type or define_attribute.")
    plural_label: Optional[str] = Field(default=None, description="Plural label for define_entity_type.")
    description: Optional[str] = Field(default="", description="Short description for entity type, attribute, or saved view.")
    icon_hint: Optional[str] = Field(default="tag", description="Optional UI icon hint for define_entity_type.")
    is_hub: bool = Field(default=True, description="Whether define_entity_type entities anchor Solar System constellations.")
    default_layout: Optional[Literal["grouped_cards", "table", "force_2d", "constellation_3d"]] = Field(
        default="table",
        description="Default layout for define_entity_type.",
    )
    enum_values: Optional[List[str]] = Field(default=None, description="Allowed values when define_attribute uses value_type='enum'.")
    target_entity_type: Optional[str] = Field(default=None, description="Target entity type when define_attribute uses value_type='entity_ref'.")
    from_entity_type: Optional[str] = Field(default=None, description="Source entity type (defaults to current agent_task).")
    from_record_id: Optional[str] = Field(default=None, description="Source record id for Basil records.")
    from_name: Optional[str] = Field(default=None, description="Source display name when resolving a conceptual/custom entity.")
    to_entity_type: Optional[str] = Field(default=None, description="Target entity type.")
    to_record_id: Optional[str] = Field(default=None, description="Target Basil record id.")
    to_name: Optional[str] = Field(default=None, description="Target display name when creating/resolving a conceptual/custom entity.")
    edge_type: Optional[str] = Field(default="relates_to", description="Typed edge kind.")
    role: Optional[str] = Field(default="", description="Optional edge role label.")
    suggested: bool = Field(default=False, description="When true, create as a suggested link/attribute awaiting user approval.")
    target_entity_id: Optional[str] = Field(default=None, description="Target graph entity ID for set_attribute, annotate, or propose_handoff.")
    attr_key: Optional[str] = Field(default=None, description="Attribute key (snake_case).")
    value: Optional[Any] = Field(default=None, description="Attribute value.")
    value_type: Optional[str] = Field(default=None, description="Explicit attribute value_type for define_attribute or set_attribute.")
    note: Optional[str] = Field(default=None, description="Passive annotation note for foreign work.")
    proposal_kind: Optional[Literal["handoff", "merge", "supersede"]] = Field(default="handoff")
    reason: Optional[str] = Field(default="", description="Short reason or 1-sentence steering summary.")
    view_spec: Optional[Dict[str, Any]] = Field(default=None, description="Declarative GraphViewSpec payload for query_view, save_view, or steer_view.")
    view_id: Optional[str] = Field(default=None, description="Existing saved view ID when updating via save_view.")
    view_name: Optional[str] = Field(default=None, description="Saved view title for save_view.")
    pinned: bool = Field(default=True, description="Whether to pin the saved view in Pensieve quick-switch strip.")
    refresh_recipe: Optional[Dict[str, Any]] = Field(default=None, description="Replayable connector/synthesis recipe for save_view.")
    refresh_kind: Optional[Literal["none", "local_derived", "external_sync"]] = Field(default="none", description="Freshness tier for save_view.")
    stale_after_hours: int = Field(default=24, ge=1, le=24 * 90, description="Hours before saved view freshness triggers a refresh offer.")
    surface_instance_id: Optional[str] = Field(default=None, description="Target Pensieve instance ID for steer_view, propose_delegation, or draft_reply.")
    delegation_prompt: Optional[str] = Field(default=None, description="Complete, self-contained instruction for the agent the user may start, for propose_delegation.")
    draft_text: Optional[str] = Field(default=None, description="Draft reply text for draft_reply.")


async def _work_ledger_impl(
    action: str,
    query: Optional[str] = None,
    external_refs: Optional[List[Dict[str, str]]] = None,
    external_records: Optional[List[Dict[str, Any]]] = None,
    entities: Optional[List[Dict[str, Any]]] = None,
    terms: Optional[List[str]] = None,
    include_turn_content: bool = True,
    max_candidates: int = 120,
    entity_ids: Optional[List[str]] = None,
    entity_type: Optional[str] = None,
    type_key: Optional[str] = None,
    label: Optional[str] = None,
    plural_label: Optional[str] = None,
    description: Optional[str] = "",
    icon_hint: Optional[str] = "tag",
    is_hub: bool = True,
    default_layout: Optional[str] = "table",
    enum_values: Optional[List[str]] = None,
    target_entity_type: Optional[str] = None,
    from_entity_type: Optional[str] = None,
    from_record_id: Optional[str] = None,
    from_name: Optional[str] = None,
    to_entity_type: Optional[str] = None,
    to_record_id: Optional[str] = None,
    to_name: Optional[str] = None,
    edge_type: Optional[str] = "relates_to",
    role: Optional[str] = "",
    suggested: bool = False,
    target_entity_id: Optional[str] = None,
    attr_key: Optional[str] = None,
    value: Optional[Any] = None,
    value_type: Optional[str] = None,
    note: Optional[str] = None,
    proposal_kind: Optional[str] = "handoff",
    reason: Optional[str] = "",
    view_spec: Optional[Dict[str, Any]] = None,
    view_id: Optional[str] = None,
    view_name: Optional[str] = None,
    pinned: bool = True,
    refresh_recipe: Optional[Dict[str, Any]] = None,
    refresh_kind: Optional[str] = "none",
    stale_after_hours: int = 24,
    surface_instance_id: Optional[str] = None,
    delegation_prompt: Optional[str] = None,
    draft_text: Optional[str] = None,
) -> str:
    from api.dependencies import get_sqlite_knowledge_service
    from api.services.agent_processing.shared import get_current_agent_context
    from api.services.entity_graph.service import EntityGraphService
    from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

    try:
        ks = get_sqlite_knowledge_service()
        service = EntityGraphService(ks)
        ctx = get_current_agent_context()
        if isinstance(ctx, dict):
            root_task_id = ctx.get("root_task_id") or ctx.get("agent_task_id")
            agent_task_id = ctx.get("agent_task_id") or root_task_id
            raw_exec_opts = ctx.get("execution_options") or (
                (ctx.get("accumulated_artifacts") or {}).get("execution_options")
                if isinstance(ctx.get("accumulated_artifacts"), dict)
                else None
            )
            surface_ctx = (
                ctx.get("surface_context")
                or (raw_exec_opts.get("surface_context") if isinstance(raw_exec_opts, dict) else None)
                or {}
            )
        else:
            root_task_id = getattr(ctx, "root_task_id", None) or getattr(ctx, "agent_task_id", None)
            agent_task_id = getattr(ctx, "agent_task_id", None) or root_task_id
            raw_exec_opts = getattr(ctx, "execution_options", None) or (
                (getattr(ctx, "accumulated_artifacts", None) or {}).get("execution_options")
                if isinstance(getattr(ctx, "accumulated_artifacts", None), dict)
                else None
            )
            surface_ctx = (
                getattr(ctx, "surface_context", None)
                or (raw_exec_opts.get("surface_context") if isinstance(raw_exec_opts, dict) else None)
                or {}
            )
        if not isinstance(surface_ctx, dict):
            surface_ctx = {}

        if action == "find_related_work":
            data = await service.find_related_work(
                external_refs=external_refs,
                entity_ids=entity_ids,
                query=query or "",
                exclude_session_id=root_task_id,
                include_done=True,
                limit=25,
            )
            return json.dumps({"success": True, **data}, ensure_ascii=False)

        if action == "list_schema":
            entity_types = await service.list_entity_type_definitions()
            attr_defs = await ks.entity_graph_repository.list_attribute_definitions(entity_type=entity_type)
            return json.dumps(
                {"success": True, "entity_types": entity_types, "attribute_definitions": attr_defs},
                ensure_ascii=False,
            )

        if action == "define_entity_type":
            key = type_key or entity_type
            if not key or not label:
                raise EntityGraphError("type_key and label are required for define_entity_type.")
            defn = await service.define_entity_type(
                type_key=key,
                label=label,
                plural_label=plural_label,
                description=description or "",
                icon_hint=icon_hint or "tag",
                is_hub=is_hub,
                default_layout=default_layout or "table",
            )
            return json.dumps({"success": True, "entity_type": defn}, ensure_ascii=False)

        if action == "define_attribute":
            if not attr_key or not label or not value_type:
                raise EntityGraphError("attr_key, label, and value_type are required for define_attribute.")
            defn = await ks.entity_graph_repository.define_attribute(
                key=attr_key,
                label=label,
                value_type=value_type,
                entity_type=entity_type,
                enum_values=enum_values,
                target_entity_type=target_entity_type,
                description=description or "",
            )
            await service.broadcast_update(kind="attribute_defined")
            return json.dumps({"success": True, "definition": defn}, ensure_ascii=False)

        if action == "bulk_upsert_entities":
            if not entities or not isinstance(entities, list):
                raise EntityGraphError("entities list is required for bulk_upsert_entities.")
            result = await service.bulk_upsert_entities(
                items=entities,
                origin="agent_auto",
                actor="agent",
                source_agent_task_id=agent_task_id,
            )
            return json.dumps({"success": True, **result}, ensure_ascii=False)

        if action == "sweep_entity_links":
            eid = target_entity_id
            resolved_ent = None
            if not eid:
                if not to_entity_type or not to_name:
                    raise EntityGraphError(
                        "Pass target_entity_id (or to_entity_type + to_name) for sweep_entity_links."
                    )
                resolved_ent = await service.resolve_record_entity(
                    entity_type=to_entity_type,
                    display_name=to_name,
                    origin="agent_auto",
                    actor="agent",
                )
                eid = resolved_ent["id"]
            sweep_res = await service.sweep_entity_links(
                entity_id=eid,
                terms=terms,
                edge_type=edge_type or "belongs_to",
                include_turn_content=include_turn_content,
                max_candidates=max_candidates,
                source_agent_task_id=agent_task_id,
            )
            payload: Dict[str, Any] = {"success": True, **sweep_res}
            if resolved_ent is not None:
                payload["entity"] = resolved_ent
            return json.dumps(payload, ensure_ascii=False)

        if action == "upsert_external_record":
            items = external_records or []
            if not items:
                raise EntityGraphError("external_records list is required for upsert_external_record.")
            if len(items) > MAX_EXTERNAL_RECORDS_PER_CALL:
                raise EntityGraphError(
                    f"upsert_external_record is capped at {MAX_EXTERNAL_RECORDS_PER_CALL} records per call; prioritize the most active/recent items."
                )
            synced_results = []
            for item in items:
                if not isinstance(item, dict):
                    continue
                res = await service.upsert_external_record(
                    source_system=str(item.get("source_system") or ""),
                    ref_kind=str(item.get("ref_kind") or "item"),
                    external_id=str(item.get("external_id") or ""),
                    display_name=str(item.get("display_name") or item.get("title") or ""),
                    source_scope=str(item.get("source_scope") or ""),
                    summary=str(item.get("summary") or ""),
                    open_url=item.get("open_url"),
                    work_state=item.get("work_state"),
                    waiting_on_user=bool(item.get("waiting_on_user", False)),
                    priority=item.get("priority"),
                    severity=item.get("severity"),
                    due_at=item.get("due_at"),
                    link_to_entity_ids=item.get("link_to_entity_ids"),
                    edge_type=str(item.get("edge_type") or "belongs_to"),
                    role=str(item.get("role") or ""),
                    synced_at=item.get("synced_at"),
                    origin="agent_auto",
                    actor="agent",
                    source_agent_task_id=agent_task_id,
                    broadcast=False,
                )
                synced_results.append({"entity": res["entity"], "edge_count": len(res["edges"])})
            if synced_results:
                await service.broadcast_update(kind="external_records_synced")
            return json.dumps(
                {"success": True, "count": len(synced_results), "records": synced_results},
                ensure_ascii=False,
            )

        if action == "link":
            if from_entity_type:
                src = await service.resolve_record_entity(
                    entity_type=from_entity_type,
                    source_record_id=from_record_id,
                    display_name=from_name,
                    origin="agent_auto",
                    actor="agent",
                )
            else:
                if not root_task_id:
                    raise EntityGraphError("Current agent task context is unavailable; specify from_entity_type and from_record_id.")
                src = await service.resolve_record_entity(entity_type="agent_task", source_record_id=root_task_id)

            if not to_entity_type:
                raise EntityGraphError("to_entity_type is required for link.")
            dst = await service.resolve_record_entity(
                entity_type=to_entity_type,
                source_record_id=to_record_id,
                display_name=to_name,
                origin="agent_auto",
                actor="agent",
            )
            edge = await service.link_entities(
                from_entity_id=src["id"],
                to_entity_id=dst["id"],
                edge_type=edge_type or "relates_to",
                role=role or "",
                origin="agent_auto",
                actor="agent",
                suggested=suggested,
                reason=reason or "",
                source_agent_task_id=agent_task_id,
            )
            return json.dumps({"success": True, "from_entity": src, "to_entity": dst, "edge": edge}, ensure_ascii=False)

        if action == "set_attribute":
            if not attr_key:
                raise EntityGraphError("attr_key is required for set_attribute.")
            eid = target_entity_id
            if not eid:
                if not root_task_id:
                    raise EntityGraphError("target_entity_id is required when no active task context exists.")
                task_ent = await service.resolve_record_entity(entity_type="agent_task", source_record_id=root_task_id)
                eid = task_ent["id"]

            resolved_value = value
            if to_entity_type and to_name and not resolved_value:
                ref_ent = await service.resolve_record_entity(
                    entity_type=to_entity_type,
                    display_name=to_name,
                    origin="agent_auto",
                    actor="agent",
                )
                resolved_value = ref_ent["id"]

            result = await service.set_entity_attribute(
                entity_id=eid,
                attr_key=attr_key,
                value=resolved_value,
                value_type=value_type,
                origin="agent_auto",
                actor="agent",
                suggested=suggested,
                reason=reason or "",
                source_agent_task_id=agent_task_id,
            )
            return json.dumps({"success": True, "result": result}, ensure_ascii=False)

        if action == "annotate":
            if not target_entity_id or not root_task_id:
                raise EntityGraphError("target_entity_id and an active task context are required for annotate.")
            edge = await service.annotate_foreign_work(
                from_root_task_id=root_task_id,
                target_entity_id=target_entity_id,
                note=note or reason or "",
                source_agent_task_id=agent_task_id,
            )
            return json.dumps({"success": True, "annotation_edge": edge}, ensure_ascii=False)

        if action == "propose_handoff":
            if not target_entity_id or not root_task_id:
                raise EntityGraphError("target_entity_id and an active task context are required for propose_handoff.")
            edge = await service.propose_handoff_or_merge(
                from_root_task_id=root_task_id,
                target_entity_id=target_entity_id,
                proposal_kind=proposal_kind or "handoff",
                reason=reason or note or "",
                source_agent_task_id=agent_task_id,
                from_entity_type=from_entity_type,
                from_record_id=from_record_id,
            )
            return json.dumps({"success": True, "proposal_edge": edge}, ensure_ascii=False)

        if action == "query_view":
            spec = GraphViewSpec(**(view_spec or {}))
            engine = GraphViewQueryEngine(ks.db_path)
            result = await engine.execute(spec)
            return json.dumps({"success": True, **result}, ensure_ascii=False)

        if action == "save_view":
            if not view_name or not view_spec:
                raise EntityGraphError("view_name and view_spec are required for save_view.")
            validated_spec = GraphViewSpec(**view_spec)
            saved = await service.save_view(
                view_id=view_id,
                name=view_name,
                description=description or "",
                spec=validated_spec.model_dump(),
                origin="agent_auto",
                pinned=pinned,
                refresh_recipe=refresh_recipe,
                refresh_kind=refresh_kind or "none",
                last_refreshed_at=utc_now_naive_iso_z(),
                stale_after_hours=stale_after_hours,
            )
            return json.dumps(
                {
                    "success": True,
                    "view": saved,
                    "deep_link": f"basil://pensieve/view/{saved['id']}",
                },
                ensure_ascii=False,
            )

        if action == "steer_view":
            if not view_spec:
                raise EntityGraphError("view_spec is required for steer_view.")
            merged_spec = dict(view_spec)
            layout_explicitly_set = bool(merged_spec.get("layout"))
            if not layout_explicitly_set:
                current_spec = surface_ctx.get("current_spec") if isinstance(surface_ctx.get("current_spec"), dict) else {}
                active_layout = current_spec.get("layout")
                if isinstance(active_layout, str) and active_layout.strip():
                    merged_spec["layout"] = active_layout.strip()
            validated_spec = GraphViewSpec(**merged_spec)
            engine = GraphViewQueryEngine(ks.db_path)
            result = await engine.execute(validated_spec)
            resolved_instance_id = (
                (surface_instance_id or "").strip()
                or str(surface_ctx.get("surface_instance_id") or "").strip()
                or None
            )
            resolved_saved_view_id = validated_spec.saved_view_id or surface_ctx.get("saved_view_id")
            summary_text = (reason or "").strip() or f"Updated view ({result['stats']['node_count']} items)."
            try:
                from api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster import (
                    AgentTaskEventBroadcaster,
                )

                await AgentTaskEventBroadcaster().broadcast(
                    {
                        "event_type": GRAPH_VIEW_STEERED_EVENT,
                        "surface_instance_id": resolved_instance_id,
                        "saved_view_id": resolved_saved_view_id,
                        "agent_task_id": agent_task_id,
                        "root_task_id": root_task_id,
                        "spec": result["spec"],
                        "result": result,
                        "layout_explicitly_set": layout_explicitly_set,
                        "summary": summary_text,
                        "reply": summary_text,
                    }
                )
            except Exception:
                logger.debug("graph_view_steered broadcast failed", exc_info=True)
            return json.dumps(
                {
                    "success": True,
                    "steered": True,
                    "surface_instance_id": resolved_instance_id,
                    "summary": summary_text,
                    "stats": result["stats"],
                    "spec": result["spec"],
                },
                ensure_ascii=False,
            )

        if action in ("propose_delegation", "draft_reply"):
            from .work_ledger_surface_actions import draft_reply_action, propose_delegation_action

            if action == "propose_delegation":
                return await propose_delegation_action(
                    delegation_prompt=delegation_prompt,
                    reason=reason,
                    surface_instance_id=surface_instance_id,
                    surface_ctx=surface_ctx,
                    agent_task_id=agent_task_id,
                    root_task_id=root_task_id,
                )
            return await draft_reply_action(
                repository=ks.entity_graph_repository,
                target_entity_id=target_entity_id,
                draft_text=draft_text,
                reason=reason,
                surface_instance_id=surface_instance_id,
                surface_ctx=surface_ctx,
                agent_task_id=agent_task_id,
                root_task_id=root_task_id,
            )

        return json.dumps({"success": False, "error": f"Unknown work_ledger action: {action}"})
    except (EntityGraphPermissionError, EntityGraphError, ValueError) as exc:
        return json.dumps({"success": False, "error": str(exc)}, ensure_ascii=False)
    except Exception:
        logger.warning("work_ledger tool call failed", exc_info=True)
        return json.dumps({"success": False, "error": "Shared work ledger operation failed."}, ensure_ascii=False)


def create_work_ledger_tool(profile=None) -> StructuredTool:
    """Create the work_ledger core tool. Compact models receive the slim description."""
    return StructuredTool.from_function(
        func=_work_ledger_impl,
        name="work_ledger",
        description=select_description_for_profile(profile, _FULL_DESCRIPTION, SLIM_DESCRIPTION),
        args_schema=WorkLedgerInput,
        coroutine=_work_ledger_impl,
    )
