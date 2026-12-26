"""High-level Shared Work Ledger and Global Entity Graph service."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    EntityGraphRepository,
    normalize_alias,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.root_summary import (
    rebuild_search_entry,
)
from .sync import (
    backfill_active_work_ledger,
    normalize_external_canonical_key,
    sync_agent_task_in_tx,
    sync_contact_in_tx,
    sync_conversation_in_tx,
    sync_meeting_in_tx,
)

logger = logging.getLogger(__name__)

GRAPH_UPDATED_EVENT = "entity_graph_updated"

SOURCE_TABLE_BY_ENTITY_TYPE = {
    "agent_task": "agent_tasks",
    "checklist_item": "agent_checklist_items",
    "todo": "todo_items",
    "meeting": "meetings",
    "conversation": "conversations",
}


class EntityGraphService:
    """Orchestrates cross-session work discovery, passive annotations, handoff proposals, agent_auto links with Undo, and typed attributes."""

    def __init__(self, knowledge_service: Any) -> None:
        self._ks = knowledge_service
        self._repo: EntityGraphRepository = knowledge_service.entity_graph_repository
        self._db_path: str = knowledge_service.db_path

    async def broadcast_update(
        self,
        *,
        entity_id: Optional[str] = None,
        root_task_id: Optional[str] = None,
        entity_type: Optional[str] = None,
        kind: str = "graph_changed",
    ) -> None:
        try:
            from api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster import (
                AgentTaskEventBroadcaster,
            )

            await AgentTaskEventBroadcaster().broadcast(
                {
                    "event_type": GRAPH_UPDATED_EVENT,
                    "kind": kind,
                    "entity_id": entity_id,
                    "entity_type": entity_type,
                    "root_task_id": root_task_id,
                }
            )
        except Exception:
            logger.debug("Entity graph WebSocket broadcast failed", exc_info=True)

    async def backfill_active_work(self, *, limit: int = 250) -> Dict[str, int]:
        def _run() -> Dict[str, int]:
            with get_sync_connection(self._db_path) as conn:
                counts = backfill_active_work_ledger(conn, limit=limit)
                conn.commit()
                return counts

        return await asyncio.to_thread(_run)

    async def define_entity_type(
        self,
        *,
        type_key: str,
        label: str,
        plural_label: Optional[str] = None,
        description: str = "",
        icon_hint: str = "tag",
        is_hub: bool = True,
        default_layout: str = "table",
        broadcast: bool = True,
    ) -> Dict[str, Any]:
        defn = await self._repo.define_entity_type(
            type_key=type_key,
            label=label,
            plural_label=plural_label,
            description=description,
            icon_hint=icon_hint,
            is_hub=is_hub,
            default_layout=default_layout,
        )
        if broadcast:
            await self.broadcast_update(kind="entity_type_defined")
        return defn

    async def list_entity_type_definitions(self, *, include_archived: bool = False) -> List[Dict[str, Any]]:
        return await self._repo.list_entity_type_definitions(include_archived=include_archived)

    async def update_entity_type(
        self,
        *,
        type_key: str,
        label: Optional[str] = None,
        plural_label: Optional[str] = None,
        description: Optional[str] = None,
        icon_hint: Optional[str] = None,
        is_hub: Optional[bool] = None,
        default_layout: Optional[str] = None,
        status: Optional[str] = None,
        broadcast: bool = True,
    ) -> Optional[Dict[str, Any]]:
        updated = await self._repo.update_entity_type(
            type_key=type_key,
            label=label,
            plural_label=plural_label,
            description=description,
            icon_hint=icon_hint,
            is_hub=is_hub,
            default_layout=default_layout,
            status=status,
        )
        if updated is not None and broadcast:
            await self.broadcast_update(kind="entity_type_updated")
        return updated

    async def delete_entity(self, entity_id: str, *, broadcast: bool = True) -> Optional[Dict[str, Any]]:
        deleted = await self._repo.delete_entity(entity_id)
        if deleted is not None and broadcast:
            await self.broadcast_update(
                kind="entity_deleted",
                entity_id=deleted["entity_id"],
                entity_type=deleted["entity_type"],
            )
        return deleted

    async def delete_entity_type(
        self,
        type_key: str,
        *,
        delete_entities: bool = True,
        broadcast: bool = True,
    ) -> Optional[Dict[str, Any]]:
        deleted = await self._repo.delete_entity_type(type_key, delete_entities=delete_entities)
        if deleted is not None and broadcast:
            await self.broadcast_update(kind="entity_type_deleted", entity_type=deleted["type_key"])
        return deleted

    async def delete_attribute_definition(self, definition_id: str, *, broadcast: bool = True) -> bool:
        deleted = await self._repo.delete_attribute_definition(definition_id)
        if deleted and broadcast:
            await self.broadcast_update(kind="attribute_definition_deleted")
        return deleted

    async def update_attribute_definition(self, definition_id: str, *, broadcast: bool = True, **changes: Any) -> Optional[Dict[str, Any]]:
        updated = await self._repo.update_attribute_definition(definition_id, **changes)
        if updated is not None and broadcast:
            await self.broadcast_update(kind="attribute_definition_updated")
        return updated

    async def delete_entity_attribute(
        self,
        *,
        entity_id: str,
        attr_key: str,
        actor: str = "user",
        broadcast: bool = True,
        reindex: bool = True,
    ) -> Dict[str, int]:
        result = await self._repo.delete_entity_attribute(entity_id=entity_id, attr_key=attr_key, actor=actor)
        changed = bool(result["values_removed"] or result["links_removed"])
        root_task_id = await self._maybe_reindex_task_chain(entity_id) if reindex and changed else None
        if broadcast and changed:
            await self.broadcast_update(entity_id=entity_id, root_task_id=root_task_id, kind="attribute_removed")
        return result

    async def delete_saved_view(self, view_id: str, *, broadcast: bool = True) -> bool:
        deleted = await self._repo.delete_saved_view(view_id)
        if deleted and broadcast:
            await self.broadcast_update(kind="saved_view_deleted")
        return deleted

    async def bulk_upsert_entities(
        self,
        *,
        items: List[Dict[str, Any]],
        origin: str = "agent_auto",
        actor: str = "agent",
        source_agent_task_id: Optional[str] = None,
        broadcast: bool = True,
    ) -> Dict[str, Any]:
        result = await self._repo.bulk_upsert_entities(
            items=items,
            origin=origin,
            actor=actor,
            source_agent_task_id=source_agent_task_id,
        )
        if broadcast and result.get("count", 0) > 0:
            await self.broadcast_update(kind="entities_bulk_upserted")
        return result

    async def sweep_entity_links(
        self,
        *,
        entity_id: str,
        terms: Optional[List[str]] = None,
        edge_type: str = "belongs_to",
        include_turn_content: bool = True,
        max_candidates: int = 120,
        score_with_model: bool = True,
        llm_model: Any = None,
        source_agent_task_id: Optional[str] = None,
        broadcast: bool = True,
    ) -> Dict[str, Any]:
        from .scoped_sweep import run_scoped_entity_sweep

        result = await run_scoped_entity_sweep(
            self._db_path,
            entity_id=entity_id,
            terms=terms,
            edge_type=edge_type,
            include_turn_content=include_turn_content,
            max_candidates=max_candidates,
            score_with_model=score_with_model,
            llm_model=llm_model,
            source_agent_task_id=source_agent_task_id,
        )
        if broadcast and (result.get("auto_linked_count", 0) > 0 or result.get("suggested_count", 0) > 0):
            await self.broadcast_update(entity_id=entity_id, kind="entity_sweep_completed")
        return result

    async def upsert_external_record(
        self,
        *,
        source_system: str,
        ref_kind: str,
        external_id: str,
        display_name: str,
        source_scope: str = "",
        summary: str = "",
        open_url: Optional[str] = None,
        work_state: Optional[str] = None,
        waiting_on_user: bool = False,
        priority: Optional[str] = None,
        severity: Optional[str] = None,
        due_at: Optional[str] = None,
        link_to_entity_ids: Optional[List[str]] = None,
        edge_type: str = "belongs_to",
        role: str = "",
        synced_at: Optional[str] = None,
        origin: str = "agent_auto",
        actor: str = "agent",
        source_agent_task_id: Optional[str] = None,
        broadcast: bool = True,
    ) -> Dict[str, Any]:
        """Upsert a graph-only external_record projection with explicit last_synced_at and optional work_state/links. Never inserts into Zettel."""
        from api.core.utc_time import utc_now_naive_iso_z
        from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
            _PRIORITY_RANK,
            _SEVERITY_RANK,
            upsert_edge_locked,
            upsert_entity_locked,
            upsert_work_state_locked,
        )

        canonical_key = normalize_external_canonical_key(
            source_system=source_system,
            ref_kind=ref_kind,
            external_id=external_id,
            source_scope=source_scope,
        )
        stamp = (synced_at or "").strip() or utc_now_naive_iso_z()

        def _run() -> Dict[str, Any]:
            with get_sync_connection(self._db_path) as conn:
                entity = upsert_entity_locked(
                    conn,
                    entity_type="external_record",
                    display_name=display_name or canonical_key,
                    canonical_key=canonical_key,
                    summary=summary,
                    origin=origin,
                    actor=actor,
                    metadata={
                        "source_system": source_system,
                        "ref_kind": ref_kind,
                        "external_id": external_id,
                        "source_scope": source_scope,
                        "open_url": open_url or "",
                        "last_synced_at": stamp,
                    },
                    last_synced_at=stamp,
                    open_url=open_url,
                )
                if work_state:
                    upsert_work_state_locked(
                        conn,
                        entity_id=entity["id"],
                        work_state=work_state,
                        waiting_on_user=waiting_on_user,
                        priority_num=_PRIORITY_RANK.get(str(priority).lower()) if priority else None,
                        severity_num=_SEVERITY_RANK.get(str(severity).lower()) if severity else None,
                        due_at=due_at,
                    )
                created_edges = []
                for target_id in (link_to_entity_ids or []):
                    tid = str(target_id or "").strip()
                    if not tid or tid == entity["id"]:
                        continue
                    edge = upsert_edge_locked(
                        conn,
                        from_entity_id=entity["id"],
                        to_entity_id=tid,
                        edge_type=edge_type or "belongs_to",
                        role=role or "",
                        origin=origin,
                        actor=actor,
                        reason=f"Synced external {source_system} {ref_kind}",
                        source_agent_task_id=source_agent_task_id,
                    )
                    created_edges.append(edge)
                conn.commit()
                return {"entity": entity, "edges": created_edges}

        result = await asyncio.to_thread(_run)
        if broadcast:
            await self.broadcast_update(entity_id=result["entity"]["id"], kind="external_record_synced")
        return result

    async def save_view(
        self,
        *,
        name: str,
        spec: Dict[str, Any],
        description: str = "",
        origin: str = "user",
        pinned: bool = False,
        view_id: Optional[str] = None,
        refresh_recipe: Optional[Dict[str, Any]] = None,
        refresh_kind: str = "none",
        last_refreshed_at: Optional[str] = None,
        stale_after_hours: int = 24,
        broadcast: bool = True,
    ) -> Dict[str, Any]:
        saved = await self._repo.save_view(
            name=name,
            spec=spec,
            description=description,
            origin=origin,
            pinned=pinned,
            view_id=view_id,
            refresh_recipe=refresh_recipe,
            refresh_kind=refresh_kind,
            last_refreshed_at=last_refreshed_at,
            stale_after_hours=stale_after_hours,
        )
        if broadcast:
            await self.broadcast_update(kind="view_saved")
        return saved

    async def resolve_record_entity(
        self,
        *,
        entity_type: str,
        source_record_id: Optional[str] = None,
        display_name: Optional[str] = None,
        canonical_key: Optional[str] = None,
        summary: str = "",
        origin: str = "agent_auto",
        actor: str = "agent",
    ) -> Dict[str, Any]:
        """Resolve an existing Basil record shadow node or create/resolve a conceptual or external entity."""
        source_table = SOURCE_TABLE_BY_ENTITY_TYPE.get(entity_type)
        if source_table and source_record_id:
            existing = await self._repo.find_by_source(source_table, source_record_id)
            if existing is not None:
                return existing
            label = display_name or await self._lookup_source_label(entity_type, source_record_id)
            return await self._repo.upsert_entity(
                entity_type=entity_type,
                display_name=label,
                source_table=source_table,
                source_record_id=source_record_id,
                summary=summary,
                origin="system",
                actor="system",
            )

        if canonical_key:
            return await self._repo.upsert_entity(
                entity_type=entity_type,
                display_name=display_name or canonical_key,
                canonical_key=canonical_key,
                summary=summary,
                origin=origin,
                actor=actor,
            )

        if not display_name or not display_name.strip():
            raise EntityGraphError("display_name is required when creating or resolving a conceptual entity.")
        norm_key = normalize_alias(display_name)
        matches = await self._repo.search_entities(query=display_name, entity_types=[entity_type], limit=10)
        for candidate in matches:
            if normalize_alias(candidate["display_name"]) == norm_key:
                return candidate
        return await self._repo.upsert_entity(
            entity_type=entity_type,
            display_name=display_name.strip(),
            canonical_key=f"{entity_type}:{norm_key}",
            summary=summary,
            origin=origin,
            actor=actor,
        )

    async def link_entities(
        self,
        *,
        from_entity_id: str,
        to_entity_id: str,
        edge_type: str = "relates_to",
        role: str = "",
        origin: str = "agent_auto",
        actor: str = "agent",
        suggested: bool = False,
        confidence: float = 0.9,
        reason: str = "",
        source_agent_task_id: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
        broadcast: bool = True,
        reindex: bool = True,
    ) -> Dict[str, Any]:
        state = "suggested" if suggested else "active"
        eff_origin = "agent_suggested" if suggested else origin
        edge = await self._repo.upsert_edge(
            from_entity_id=from_entity_id,
            to_entity_id=to_entity_id,
            edge_type=edge_type,
            role=role,
            state=state,
            origin=eff_origin,
            actor=actor,
            confidence=confidence,
            reason=reason,
            source_agent_task_id=source_agent_task_id,
            metadata=metadata,
        )
        root_task_id = await self._maybe_reindex_task_chain(from_entity_id, to_entity_id) if reindex else None
        if broadcast:
            await self.broadcast_update(entity_id=from_entity_id, root_task_id=root_task_id, kind="edge_upserted")
        return edge

    async def set_entity_attribute(
        self,
        *,
        entity_id: str,
        attr_key: str,
        value: Any,
        value_type: Optional[str] = None,
        origin: str = "agent_auto",
        actor: str = "agent",
        suggested: bool = False,
        confidence: float = 0.9,
        reason: str = "",
        source_agent_task_id: Optional[str] = None,
        broadcast: bool = True,
        reindex: bool = True,
    ) -> Dict[str, Any]:
        result = await self._repo.set_attribute(
            entity_id=entity_id,
            attr_key=attr_key,
            value=value,
            value_type=value_type,
            state="suggested" if suggested else "active",
            origin="agent_suggested" if suggested else origin,
            actor=actor,
            confidence=confidence,
            reason=reason,
            source_agent_task_id=source_agent_task_id,
        )
        root_task_id = await self._maybe_reindex_task_chain(entity_id) if reindex else None
        if broadcast:
            await self.broadcast_update(entity_id=entity_id, root_task_id=root_task_id, kind="attribute_set")
        return result

    async def merge_entities(
        self,
        *,
        source_entity_id: str,
        target_entity_id: str,
        actor: str = "user",
    ) -> Dict[str, Any]:
        """Atomically merge source_entity_id into target_entity_id, reindex affected task chains, and broadcast."""
        result = await self._repo.merge_entities(
            source_entity_id=source_entity_id,
            target_entity_id=target_entity_id,
            actor=actor,
        )
        affected_task_ids = result.get("affected_task_ids") or []
        if affected_task_ids:
            def _reindex_tasks() -> None:
                with get_sync_connection(self._db_path) as conn:
                    for rid in affected_task_ids:
                        exists = conn.execute("SELECT 1 FROM agent_tasks WHERE id = ?", (rid,)).fetchone()
                        if exists:
                            rebuild_search_entry(conn, rid)
                    conn.commit()

            await asyncio.to_thread(_reindex_tasks)
        await self.broadcast_update(
            entity_id=result["target_entity"]["id"],
            root_task_id=affected_task_ids[0] if affected_task_ids else None,
            kind="entity_merged",
        )
        return result

    async def _refuse_record_backed_edge_removal(self, edge_id: str) -> None:
        """A link that is a projection of a record's own data comes back on the next sync, so removing it here would only mislead. The owner removes it on the record instead."""
        from .edge_classification import is_record_backed_edge

        def _read() -> Optional[Dict[str, Any]]:
            with get_sync_connection(self._db_path) as conn:
                row = conn.execute(
                    """
                    SELECT e.edge_type, e.role, e.origin, f.entity_type AS from_type, t.entity_type AS to_type
                    FROM graph_edges e
                    JOIN graph_entities f ON f.id = e.from_entity_id
                    JOIN graph_entities t ON t.id = e.to_entity_id
                    WHERE e.id = ?
                    """,
                    (edge_id,),
                ).fetchone()
                return dict(row) if row is not None else None

        row = await asyncio.to_thread(_read)
        if row is not None and is_record_backed_edge(
            edge_type=row["edge_type"],
            role=row["role"],
            origin=row["origin"],
            from_entity_type=row["from_type"],
            to_entity_type=row["to_type"],
        ):
            raise EntityGraphError(
                "This link comes from the record itself, so it returns whenever the record changes. Remove it by editing the record, or delete the record."
            )

    async def undo_or_review_edge(
        self,
        *,
        edge_id: str,
        action: str,
        actor: str = "user",
        source_agent_task_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        state_map = {"undo": "undone", "accept": "active", "dismiss": "dismissed"}
        if action not in state_map:
            raise EntityGraphError(f"Unsupported edge review action: {action}")
        if action in ("undo", "dismiss"):
            await self._refuse_record_backed_edge_removal(edge_id)
        edge = await self._repo.update_edge_state(
            edge_id=edge_id,
            state=state_map[action],
            actor=actor,
            source_agent_task_id=source_agent_task_id,
        )
        if edge is not None:
            coordination_result: Dict[str, Any] = {"applied": False, "affected_root_task_ids": []}
            if action == "accept" and edge.get("edge_type") in ("duplicates", "handoff_proposed", "supersedes"):
                def _apply_coord() -> Dict[str, Any]:
                    from api.services.entity_graph.coordination import apply_accepted_coordination_edge_sync

                    with get_sync_connection(self._db_path) as conn:
                        res = apply_accepted_coordination_edge_sync(conn, edge=edge, actor=actor)
                        conn.commit()
                        return res

                coordination_result = await asyncio.to_thread(_apply_coord)
                for affected_root in coordination_result.get("affected_root_task_ids") or []:
                    try:
                        from api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster import (
                            AgentTaskEventBroadcaster,
                        )

                        await AgentTaskEventBroadcaster().broadcast(
                            {
                                "event_type": "checklist_updated",
                                "root_task_id": affected_root,
                            }
                        )
                    except Exception:
                        logger.debug("Checklist WebSocket broadcast failed after coordination accept", exc_info=True)
            root_task_id = await self._maybe_reindex_task_chain(edge["from_entity_id"], edge["to_entity_id"])
            await self.broadcast_update(entity_id=edge["from_entity_id"], root_task_id=root_task_id, kind=f"edge_{action}")
            if coordination_result.get("applied"):
                edge = {**edge, "coordination": coordination_result}
        return edge

    async def undo_or_review_attribute(
        self,
        *,
        attribute_id: str,
        action: str,
        actor: str = "user",
    ) -> Optional[Dict[str, Any]]:
        state_map = {"undo": "undone", "accept": "active", "dismiss": "dismissed"}
        if action not in state_map:
            raise EntityGraphError(f"Unsupported attribute review action: {action}")
        attr = await self._repo.update_attribute_state(
            attribute_id=attribute_id,
            state=state_map[action],
            actor=actor,
        )
        if attr is not None:
            root_task_id = await self._maybe_reindex_task_chain(attr["entity_id"])
            await self.broadcast_update(entity_id=attr["entity_id"], root_task_id=root_task_id, kind=f"attribute_{action}")
        return attr

    async def find_related_work(
        self,
        *,
        external_refs: Optional[List[Dict[str, str]]] = None,
        entity_ids: Optional[List[str]] = None,
        query: str = "",
        exclude_session_id: Optional[str] = None,
        include_done: bool = True,
        limit: int = 25,
    ) -> Dict[str, Any]:
        """Find overlapping tasks, checklist items, To-Dos, meetings, and annotations sharing external anchors or conceptual entities."""

        def _query() -> Dict[str, Any]:
            with get_sync_connection(self._db_path) as conn:
                seed_ids = set(entity_ids or [])
                matched_anchors: List[Dict[str, Any]] = []
                for ref in external_refs or []:
                    key = normalize_external_canonical_key(
                        source_system=ref.get("source_system", "external"),
                        ref_kind=ref.get("ref_kind", "record"),
                        external_id=ref.get("external_id", ""),
                        source_scope=ref.get("source_scope", ""),
                    )
                    row = conn.execute(
                        "SELECT * FROM graph_entities WHERE entity_type = 'external_record' AND canonical_key = ?",
                        (key,),
                    ).fetchone()
                    if row is not None:
                        seed_ids.add(row["id"])
                        matched_anchors.append({"entity_id": row["id"], "canonical_key": key, "display_name": row["display_name"]})

                if query.strip():
                    like = f"%{normalize_alias(query)}%"
                    rows = conn.execute(
                        """
                        SELECT id FROM graph_entities
                        WHERE status = 'active' AND (
                            LOWER(display_name) LIKE ?
                            OR EXISTS (SELECT 1 FROM entity_aliases a WHERE a.entity_id = graph_entities.id AND a.alias_normalized LIKE ?)
                        )
                        LIMIT 20
                        """,
                        (like, like),
                    ).fetchall()
                    for r in rows:
                        seed_ids.add(r["id"])

                if not seed_ids:
                    return {"matched_anchors": matched_anchors, "related_work": [], "annotations": []}

                placeholders = ",".join("?" for _ in seed_ids)
                work_rows = conn.execute(
                    f"""
                    SELECT DISTINCT
                        w.id, w.entity_type, w.display_name, w.source_table, w.source_record_id, w.summary, w.updated_at,
                        ws.work_state, ws.waiting_on_user, ws.owner_session_id, ws.priority_num, ws.due_at,
                        COALESCE(NULLIF(ot.title, ''), NULLIF(ot.original_prompt, '')) AS owner_task_title,
                        e.edge_type, e.reason AS edge_reason, e.origin AS edge_origin
                    FROM graph_edges e
                    JOIN graph_entities w ON w.id = CASE
                        WHEN e.from_entity_id IN ({placeholders}) THEN e.to_entity_id
                        ELSE e.from_entity_id
                    END
                    LEFT JOIN entity_work_state ws ON ws.entity_id = w.id
                    LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                    WHERE (e.from_entity_id IN ({placeholders}) OR e.to_entity_id IN ({placeholders}))
                      AND e.state = 'active'
                      AND w.status = 'active'
                      AND w.entity_type IN ('agent_task', 'checklist_item', 'todo', 'meeting', 'conversation')
                    ORDER BY ws.waiting_on_user DESC, w.updated_at DESC
                    LIMIT ?
                    """,
                    (*seed_ids, *seed_ids, *seed_ids, max(1, min(limit, 100))),
                ).fetchall()

                related: List[Dict[str, Any]] = []
                for row in work_rows:
                    item = dict(row)
                    if exclude_session_id and item.get("owner_session_id") == exclude_session_id:
                        continue
                    if not include_done and item.get("work_state") in ("done", "canceled", "archived"):
                        continue
                    item["waiting_on_user"] = bool(item.get("waiting_on_user"))
                    related.append(item)

                work_ids = [r["id"] for r in related]
                annotations: List[Dict[str, Any]] = []
                if work_ids:
                    w_ph = ",".join("?" for _ in work_ids)
                    ann_rows = conn.execute(
                        f"""
                        SELECT e.id, e.from_entity_id, e.to_entity_id, e.reason, e.source_agent_task_id, e.created_at,
                               src.display_name AS from_display_name
                        FROM graph_edges e
                        JOIN graph_entities src ON src.id = e.from_entity_id
                        WHERE e.to_entity_id IN ({w_ph}) AND e.edge_type = 'annotates' AND e.state = 'active'
                        ORDER BY e.created_at DESC LIMIT 30
                        """,
                        tuple(work_ids),
                    ).fetchall()
                    annotations = [dict(a) for a in ann_rows]

                return {
                    "matched_anchors": matched_anchors,
                    "related_work": related,
                    "annotations": annotations,
                }

        return await asyncio.to_thread(_query)

    async def annotate_foreign_work(
        self,
        *,
        from_root_task_id: str,
        target_entity_id: str,
        note: str,
        source_agent_task_id: Optional[str] = None,
        broadcast: bool = True,
        reindex: bool = True,
    ) -> Dict[str, Any]:
        """Attach a non-destructive passive annotation from one agent session onto another session's work item without mutating its status or revision."""
        clean_note = (note or "").strip()[:500]
        if not clean_note:
            raise EntityGraphError("Annotation note is required.")
        source_entity = await self.resolve_record_entity(
            entity_type="agent_task",
            source_record_id=from_root_task_id,
        )
        return await self.link_entities(
            from_entity_id=source_entity["id"],
            to_entity_id=target_entity_id,
            edge_type="annotates",
            role=f"note:{(source_agent_task_id or from_root_task_id)[:12]}",
            origin="agent_auto",
            actor="agent",
            suggested=False,
            reason=clean_note,
            source_agent_task_id=source_agent_task_id or from_root_task_id,
            metadata={"note": clean_note},
            broadcast=broadcast,
            reindex=reindex,
        )

    async def propose_handoff_or_merge(
        self,
        *,
        from_root_task_id: str,
        target_entity_id: str,
        proposal_kind: str,
        reason: str,
        source_agent_task_id: Optional[str] = None,
        from_entity_type: Optional[str] = None,
        from_record_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a suggested handoff or duplicate-merge proposal requiring explicit user approval."""
        if proposal_kind not in ("handoff", "merge", "supersede"):
            raise EntityGraphError(f"Unsupported proposal_kind: {proposal_kind}")
        if from_entity_type and from_record_id:
            source_entity = await self.resolve_record_entity(
                entity_type=from_entity_type,
                source_record_id=from_record_id,
            )
        else:
            source_entity = await self.resolve_record_entity(
                entity_type="agent_task",
                source_record_id=from_root_task_id,
            )
        edge_type = "handoff_proposed" if proposal_kind == "handoff" else ("duplicates" if proposal_kind == "merge" else "supersedes")
        return await self.link_entities(
            from_entity_id=source_entity["id"],
            to_entity_id=target_entity_id,
            edge_type=edge_type,
            role=proposal_kind,
            origin="agent_suggested",
            actor="agent",
            suggested=True,
            reason=reason,
            source_agent_task_id=source_agent_task_id or from_root_task_id,
            metadata={"proposal_kind": proposal_kind},
        )

    async def get_task_graph_context(self, root_task_id: str) -> Dict[str, Any]:
        """Return the root task's linked entities, attributes, suggested proposals, incoming annotations, shared checklist items, and related work."""
        return await self.get_record_graph_context(entity_type="agent_task", source_record_id=root_task_id)

    async def get_record_graph_context(self, entity_type: str, source_record_id: str) -> Dict[str, Any]:
        """Unified cross-surface graph context for any Basil record (agent_task, todo, meeting, conversation, contact, checklist_item)."""
        record_entity = await self.resolve_record_entity(entity_type=entity_type, source_record_id=source_record_id)
        neighborhood = await self._repo.get_entity_neighborhood(record_entity["id"], include_suggested=True)
        own_checklist_entity_ids: List[str] = []
        if neighborhood:
            neighbors = neighborhood.get("neighbors", {})
            filtered_edges = []
            kept_neighbor_ids = set()
            for edge in neighborhood.get("edges", []):
                other_id = (
                    edge["to_entity_id"]
                    if edge["from_entity_id"] == record_entity["id"]
                    else edge["from_entity_id"]
                )
                other = neighbors.get(other_id)
                if (
                    entity_type == "agent_task"
                    and edge.get("edge_type") == "belongs_to"
                    and edge.get("origin") == "system"
                    and edge.get("to_entity_id") == record_entity["id"]
                    and other is not None
                    and other.get("entity_type") == "checklist_item"
                ):
                    own_checklist_entity_ids.append(other_id)
                    continue
                filtered_edges.append(edge)
                kept_neighbor_ids.add(other_id)
            neighborhood = {
                **neighborhood,
                "edges": filtered_edges,
                "neighbors": {nid: n for nid, n in neighbors.items() if nid in kept_neighbor_ids},
            }
        anchor_types = ("external_record", "client", "initiative", "project", "matter", "meeting", "contact", "workspace", "topic")
        anchor_ids_set = {
            eid
            for eid, n in (neighborhood or {}).get("neighbors", {}).items()
            if n["entity_type"] in anchor_types
        }
        if entity_type in ("meeting", "contact", "conversation"):
            anchor_ids_set.add(record_entity["id"])
        anchor_names: Dict[str, str] = {
            eid: str(n.get("display_name") or "")
            for eid, n in (neighborhood or {}).get("neighbors", {}).items()
            if eid in anchor_ids_set
        }
        if own_checklist_entity_ids:
            def _fetch_checklist_anchors() -> List[Dict[str, Any]]:
                with get_sync_connection(self._db_path) as conn:
                    ph = ",".join("?" for _ in own_checklist_entity_ids)
                    at_ph = ",".join("?" for _ in anchor_types)
                    rows = conn.execute(
                        f"""
                        SELECT DISTINCT a.id, a.display_name
                        FROM graph_edges e
                        JOIN graph_entities a ON a.id = CASE
                            WHEN e.from_entity_id IN ({ph}) THEN e.to_entity_id
                            ELSE e.from_entity_id
                        END
                        WHERE (e.from_entity_id IN ({ph}) OR e.to_entity_id IN ({ph}))
                          AND e.state = 'active'
                          AND a.status = 'active'
                          AND a.entity_type IN ({at_ph})
                        """,
                        (*own_checklist_entity_ids, *own_checklist_entity_ids, *own_checklist_entity_ids, *anchor_types),
                    ).fetchall()
                    return [dict(r) for r in rows]

            for anchor_row in await asyncio.to_thread(_fetch_checklist_anchors):
                aid = str(anchor_row["id"])
                anchor_ids_set.add(aid)
                anchor_names.setdefault(aid, str(anchor_row.get("display_name") or ""))

        related = await self.find_related_work(
            entity_ids=sorted(anchor_ids_set),
            exclude_session_id=source_record_id if entity_type == "agent_task" else None,
            include_done=True,
            limit=20,
        )
        excluded_self_ids = {record_entity["id"], *own_checklist_entity_ids}
        filtered_related = [
            item
            for item in related["related_work"]
            if item.get("id") not in excluded_self_ids
            and not (item.get("entity_type") == entity_type and item.get("source_record_id") == source_record_id)
        ]

        def _fetch_extras() -> tuple[Dict[str, Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
            from api.services.entity_graph.coordination import (
                fetch_incoming_annotations_sync,
                fetch_shared_checklist_items_sync,
            )

            with get_sync_connection(self._db_path) as conn:
                owner_lookup: Dict[str, Dict[str, Any]] = {}
                if neighborhood and neighborhood.get("neighbors"):
                    neighbor_ids = list(neighborhood["neighbors"].keys())
                    ph = ",".join("?" for _ in neighbor_ids)
                    rows = conn.execute(
                        f"""
                        SELECT ws.entity_id, ws.owner_session_id,
                               COALESCE(NULLIF(ot.title, ''), NULLIF(ot.original_prompt, '')) AS owner_task_title
                        FROM entity_work_state ws
                        LEFT JOIN agent_tasks ot ON ot.id = ws.owner_session_id
                        WHERE ws.entity_id IN ({ph})
                        """,
                        tuple(neighbor_ids),
                    ).fetchall()
                    owner_lookup = {
                        str(r["entity_id"]): {
                            "owner_session_id": r["owner_session_id"],
                            "owner_task_title": r["owner_task_title"],
                        }
                        for r in rows
                    }
                incoming_annotations = fetch_incoming_annotations_sync(
                    conn,
                    target_entity_ids=[record_entity["id"], *own_checklist_entity_ids],
                )
                shared_items: List[Dict[str, Any]] = []
                shared_with_tasks: Dict[str, List[Dict[str, Any]]] = {}
                if entity_type == "agent_task":
                    shared_items, shared_with_tasks = fetch_shared_checklist_items_sync(
                        conn,
                        task_entity_id=record_entity["id"],
                        own_checklist_entity_ids=own_checklist_entity_ids,
                    )
                return owner_lookup, incoming_annotations, shared_items, shared_with_tasks

        owner_lookup, incoming_annotations, shared_items, shared_with_tasks = await asyncio.to_thread(_fetch_extras)
        if neighborhood and neighborhood.get("neighbors"):
            for nid, ndata in neighborhood["neighbors"].items():
                owner_info = owner_lookup.get(nid)
                if owner_info:
                    ndata["owner_session_id"] = owner_info["owner_session_id"]
                    ndata["owner_task_title"] = owner_info["owner_task_title"]
        return {
            "entity": record_entity,
            "task_entity": record_entity,
            "neighborhood": neighborhood,
            "related_work": filtered_related,
            "annotations": related["annotations"],
            "incoming_annotations": incoming_annotations,
            "shared_checklist_items": shared_items,
            "shared_with_tasks": shared_with_tasks,
        }

    async def _lookup_source_label(self, entity_type: str, source_record_id: str) -> str:
        def _run() -> str:
            with get_sync_connection(self._db_path) as conn:
                if entity_type == "agent_task":
                    row = conn.execute(
                        "SELECT COALESCE(NULLIF(title, ''), NULLIF(original_prompt, ''), id) AS label FROM agent_tasks WHERE id = ?",
                        (source_record_id,),
                    ).fetchone()
                    if row:
                        sync_agent_task_in_tx(conn, root_task_id=source_record_id, title=str(row["label"]))
                        return str(row["label"])
                elif entity_type == "meeting":
                    fts_exists = conn.execute(
                        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meeting_transcript_fts'"
                    ).fetchone()
                    if fts_exists:
                        row = conn.execute(
                            "SELECT name, purpose, participants FROM meeting_transcript_fts WHERE meeting_id = ?",
                            (source_record_id,),
                        ).fetchone()
                        if row and row["name"]:
                            sync_meeting_in_tx(
                                conn,
                                meeting_id=source_record_id,
                                name=str(row["name"]),
                                purpose=str(row["purpose"] or ""),
                                participants=str(row["participants"] or ""),
                            )
                            return str(row["name"])
                elif entity_type == "conversation":
                    row = conn.execute("SELECT title FROM conversations WHERE id = ?", (source_record_id,)).fetchone()
                    if row and row["title"]:
                        sync_conversation_in_tx(conn, conversation_id=source_record_id, title=str(row["title"]))
                        return str(row["title"])
                elif entity_type == "todo":
                    row = conn.execute("SELECT title FROM todo_items WHERE id = ?", (source_record_id,)).fetchone()
                    if row and row["title"]:
                        return str(row["title"])
                elif entity_type == "checklist_item":
                    row = conn.execute("SELECT title FROM agent_checklist_items WHERE id = ?", (source_record_id,)).fetchone()
                    if row and row["title"]:
                        return str(row["title"])
                return f"{entity_type} {source_record_id[:8]}"

        return await asyncio.to_thread(_run)

    async def reindex_task_entities(self, *entity_ids: str) -> Optional[str]:
        """Rebuild agent_task_search_fts once for any agent_task nodes among entity_ids."""
        return await self._maybe_reindex_task_chain(*entity_ids)

    async def _maybe_reindex_task_chain(self, *entity_ids: str) -> Optional[str]:
        def _run() -> Optional[str]:
            with get_sync_connection(self._db_path) as conn:
                reindexed: Optional[str] = None
                for eid in entity_ids:
                    row = conn.execute(
                        "SELECT source_table, source_record_id FROM graph_entities WHERE id = ?",
                        (eid,),
                    ).fetchone()
                    if row and row["source_table"] == "agent_tasks" and row["source_record_id"]:
                        root_id = str(row["source_record_id"])
                        exists = conn.execute("SELECT 1 FROM agent_tasks WHERE id = ?", (root_id,)).fetchone()
                        if exists:
                            rebuild_search_entry(conn, root_id)
                            reindexed = root_id
                conn.commit()
                return reindexed

        return await asyncio.to_thread(_run)
