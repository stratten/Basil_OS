"""SQLite repository for graph_entities, entity_aliases, graph_edges, entity_attributes, entity_work_state, graph_events, and graph_saved_views."""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from typing import Any, Dict, List, Optional, Tuple

from ..infrastructure.connection import get_sync_connection, run_in_worker_thread
from ..schema_management.entity_graph_schema import (
    ATTRIBUTE_VALUE_TYPES,
    EDGE_TYPES,
    ENTITY_TYPES,
    SEEDED_ATTRIBUTE_KEYS,
    WORK_STATES,
    ensure_contact_entity_type_locked,
)

_SEVERITY_RANK = {"low": 1.0, "medium": 2.0, "high": 3.0, "critical": 4.0}
_PRIORITY_RANK = {"low": 1.0, "normal": 2.0, "high": 3.0, "urgent": 4.0}
_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")


class EntityGraphError(ValueError):
    """Raised on invalid entity graph payloads or constraints."""


class EntityGraphPermissionError(EntityGraphError):
    """Raised when an agent attempts to overwrite or undo a user-owned record."""


def normalize_alias(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").strip()).lower()


def normalize_attr_key(key: str) -> str:
    cleaned = re.sub(r"[^a-z0-9_]+", "_", (key or "").strip().lower()).strip("_")
    if not cleaned or not _KEY_RE.match(cleaned):
        raise EntityGraphError(f"Invalid attribute key: {key!r}")
    return cleaned


def _row_to_entity(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    data["metadata"] = json.loads(data.pop("metadata_json") or "{}")
    return data


def _row_to_edge(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    data["metadata"] = json.loads(data.pop("metadata_json") or "{}")
    return data


def _row_to_attr(row: sqlite3.Row) -> Dict[str, Any]:
    data = dict(row)
    vtype = data["value_type"]
    if vtype in ("text", "enum", "entity_ref"):
        value = data["text_value"]
    elif vtype == "number":
        value = data["num_value"]
    elif vtype == "date":
        value = data["date_value"]
    elif vtype == "boolean":
        value = bool(data["bool_value"]) if data["bool_value"] is not None else None
    else:
        value = json.loads(data["json_value"]) if data["json_value"] else None
    data["value"] = value
    return data


def _record_event_locked(
    conn: sqlite3.Connection,
    *,
    event_kind: str,
    target_kind: str,
    target_id: str,
    actor: str,
    source_agent_task_id: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = None,
) -> None:
    conn.execute(
        """
        INSERT INTO graph_events (id, event_kind, target_kind, target_id, actor, source_agent_task_id, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            str(uuid.uuid4()),
            event_kind,
            target_kind,
            target_id,
            actor if actor in ("system", "user", "agent") else "system",
            source_agent_task_id,
            json.dumps(payload or {}, default=str),
        ),
    )


def _validate_entity_type_locked(conn: sqlite3.Connection, entity_type: str) -> str:
    """Validate entity_type against active entity_type_definitions, lazily ensuring 'contact' when first accessed."""
    clean_type = (entity_type or "").strip().lower()
    if not clean_type:
        raise EntityGraphError(f"Unsupported entity_type: {entity_type}")
    if clean_type == "contact":
        ensure_contact_entity_type_locked(conn)
        return "contact"
    row = conn.execute(
        "SELECT 1 FROM entity_type_definitions WHERE type_key = ? AND status = 'active'",
        (clean_type,),
    ).fetchone()
    if row is None:
        raise EntityGraphError(
            f"Unsupported entity_type: {entity_type}. Define custom types via define_entity_type first."
        )
    return clean_type


def upsert_entity_locked(
    conn: sqlite3.Connection,
    *,
    entity_type: str,
    display_name: str,
    canonical_key: Optional[str] = None,
    source_table: Optional[str] = None,
    source_record_id: Optional[str] = None,
    summary: str = "",
    origin: str = "system",
    actor: str = "system",
    metadata: Optional[Dict[str, Any]] = None,
    last_synced_at: Optional[str] = None,
    open_url: Optional[str] = None,
) -> Dict[str, Any]:
    """Idempotently resolve or insert a graph_entities row inside an existing SQLite transaction."""
    entity_type = _validate_entity_type_locked(conn, entity_type)
    clean_name = (display_name or "").strip()[:240]
    if not clean_name:
        raise EntityGraphError("display_name is required")
    clean_canonical = canonical_key.strip() if canonical_key and canonical_key.strip() else None
    clean_open_url = open_url.strip()[:1000] if open_url and open_url.strip() else None

    existing = None
    if source_table and source_record_id:
        existing = conn.execute(
            "SELECT * FROM graph_entities WHERE source_table = ? AND source_record_id = ?",
            (source_table, source_record_id),
        ).fetchone()
    if existing is None and clean_canonical:
        existing = conn.execute(
            "SELECT * FROM graph_entities WHERE entity_type = ? AND canonical_key = ?",
            (entity_type, clean_canonical),
        ).fetchone()

    if existing is not None:
        entity_id = existing["id"]
        if existing["merged_into_entity_id"]:
            target = conn.execute(
                "SELECT * FROM graph_entities WHERE id = ?",
                (existing["merged_into_entity_id"],),
            ).fetchone()
            if target is not None:
                return _row_to_entity(target)
        merged_meta = json.loads(existing["metadata_json"] or "{}")
        if metadata:
            merged_meta.update(metadata)
        next_name = existing["display_name"] if (actor == "agent" and existing["last_actor"] == "user") else clean_name
        next_summary = summary[:1000] if summary else existing["summary"]
        next_actor = existing["last_actor"] if (actor == "system" and existing["last_actor"] == "user") else actor
        next_synced_at = last_synced_at if last_synced_at is not None else existing["last_synced_at"]
        next_open_url = clean_open_url if clean_open_url is not None else existing["open_url"]
        conn.execute(
            """
            UPDATE graph_entities
            SET display_name = ?, summary = ?, metadata_json = ?, last_actor = ?,
                last_synced_at = ?, open_url = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (
                next_name,
                next_summary,
                json.dumps(merged_meta, default=str),
                next_actor,
                next_synced_at,
                next_open_url,
                entity_id,
            ),
        )
        row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
        return _row_to_entity(row)

    entity_id = str(uuid.uuid4())
    conn.execute(
        """
        INSERT INTO graph_entities (
            id, entity_type, display_name, canonical_key, source_table, source_record_id,
            summary, status, origin, last_actor, metadata_json, last_synced_at, open_url
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
        """,
        (
            entity_id,
            entity_type,
            clean_name,
            clean_canonical,
            source_table,
            source_record_id,
            (summary or "")[:1000],
            origin if origin in ("system", "user", "agent_auto", "agent_suggested") else "system",
            actor if actor in ("system", "user", "agent") else "system",
            json.dumps(metadata or {}, default=str),
            last_synced_at,
            clean_open_url,
        ),
    )
    norm = normalize_alias(clean_name)
    if norm:
        conn.execute(
            """
            INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
            VALUES (?, ?, ?, ?, ?)
            """,
            (str(uuid.uuid4()), entity_id, clean_name, norm, origin),
        )
    _record_event_locked(
        conn,
        event_kind="entity_created",
        target_kind="entity",
        target_id=entity_id,
        actor=actor,
        payload={"entity_type": entity_type, "display_name": clean_name},
    )
    row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
    return _row_to_entity(row)


def upsert_edge_locked(
    conn: sqlite3.Connection,
    *,
    from_entity_id: str,
    to_entity_id: str,
    edge_type: str,
    role: str = "",
    state: str = "active",
    origin: str = "system",
    actor: str = "system",
    confidence: float = 1.0,
    reason: str = "",
    source_agent_task_id: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if edge_type not in EDGE_TYPES:
        raise EntityGraphError(f"Unsupported edge_type: {edge_type}")
    if from_entity_id == to_entity_id:
        raise EntityGraphError("Self-referential graph edges are not allowed.")
    clean_role = (role or "").strip()[:64]
    existing = conn.execute(
        """
        SELECT * FROM graph_edges
        WHERE from_entity_id = ? AND to_entity_id = ? AND edge_type = ? AND role = ?
        """,
        (from_entity_id, to_entity_id, edge_type, clean_role),
    ).fetchone()
    if existing is not None:
        if actor == "agent" and existing["last_actor"] == "user":
            raise EntityGraphPermissionError("Cannot overwrite a user-authored graph link from an agent.")
        if existing["state"] in ("dismissed", "undone") and existing["last_actor"] == "user" and actor != "user":
            # The user removed this link. A sync, a sweep, or an agent must not bring it back; only the user can, by linking again or restoring it.
            return _row_to_edge(existing)
        merged_meta = json.loads(existing["metadata_json"] or "{}")
        if metadata:
            merged_meta.update(metadata)
        conn.execute(
            """
            UPDATE graph_edges
            SET state = ?, origin = ?, last_actor = ?, confidence = ?, reason = ?,
                source_agent_task_id = COALESCE(?, source_agent_task_id),
                metadata_json = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (
                state,
                origin,
                actor,
                float(confidence),
                (reason or "")[:500],
                source_agent_task_id,
                json.dumps(merged_meta, default=str),
                existing["id"],
            ),
        )
        _record_event_locked(
            conn,
            event_kind="edge_updated",
            target_kind="edge",
            target_id=existing["id"],
            actor=actor,
            source_agent_task_id=source_agent_task_id,
            payload={"state": state, "edge_type": edge_type},
        )
        return _row_to_edge(conn.execute("SELECT * FROM graph_edges WHERE id = ?", (existing["id"],)).fetchone())

    edge_id = str(uuid.uuid4())
    conn.execute(
        """
        INSERT INTO graph_edges (
            id, from_entity_id, to_entity_id, edge_type, role, state, origin, last_actor,
            confidence, reason, source_agent_task_id, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            edge_id,
            from_entity_id,
            to_entity_id,
            edge_type,
            clean_role,
            state,
            origin,
            actor,
            float(confidence),
            (reason or "")[:500],
            source_agent_task_id,
            json.dumps(metadata or {}, default=str),
        ),
    )
    _record_event_locked(
        conn,
        event_kind="edge_created",
        target_kind="edge",
        target_id=edge_id,
        actor=actor,
        source_agent_task_id=source_agent_task_id,
        payload={"from_entity_id": from_entity_id, "to_entity_id": to_entity_id, "edge_type": edge_type, "state": state},
    )
    return _row_to_edge(conn.execute("SELECT * FROM graph_edges WHERE id = ?", (edge_id,)).fetchone())


def upsert_work_state_locked(
    conn: sqlite3.Connection,
    *,
    entity_id: str,
    work_state: str,
    waiting_on_user: bool = False,
    owner_session_id: Optional[str] = None,
    severity_num: Optional[float] = None,
    priority_num: Optional[float] = None,
    effort_num: Optional[float] = None,
    due_at: Optional[str] = None,
) -> None:
    if work_state not in WORK_STATES:
        raise EntityGraphError(f"Unsupported work_state: {work_state}")
    existing = conn.execute("SELECT * FROM entity_work_state WHERE entity_id = ?", (entity_id,)).fetchone()
    if existing is None:
        conn.execute(
            """
            INSERT INTO entity_work_state (
                entity_id, work_state, waiting_on_user, owner_session_id,
                severity_num, priority_num, effort_num, due_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entity_id,
                work_state,
                1 if waiting_on_user else 0,
                owner_session_id,
                severity_num,
                priority_num,
                effort_num,
                due_at,
            ),
        )
    else:
        conn.execute(
            """
            UPDATE entity_work_state
            SET work_state = ?,
                waiting_on_user = ?,
                owner_session_id = COALESCE(?, owner_session_id),
                severity_num = COALESCE(?, severity_num),
                priority_num = COALESCE(?, priority_num),
                effort_num = COALESCE(?, effort_num),
                due_at = COALESCE(?, due_at),
                updated_at = CURRENT_TIMESTAMP
            WHERE entity_id = ?
            """,
            (
                work_state,
                1 if waiting_on_user else 0,
                owner_session_id,
                severity_num,
                priority_num,
                effort_num,
                due_at,
                entity_id,
            ),
        )


def _sync_work_state_attr_projection_locked(
    conn: sqlite3.Connection,
    *,
    entity_id: str,
    attr_key: str,
    value: Any,
) -> None:
    row = conn.execute("SELECT entity_id FROM entity_work_state WHERE entity_id = ?", (entity_id,)).fetchone()
    if row is None:
        return
    if attr_key == "severity":
        rank = _SEVERITY_RANK.get(str(value).lower()) if value is not None else None
        conn.execute("UPDATE entity_work_state SET severity_num = ?, updated_at = CURRENT_TIMESTAMP WHERE entity_id = ?", (rank, entity_id))
    elif attr_key == "priority":
        rank = _PRIORITY_RANK.get(str(value).lower()) if value is not None else None
        conn.execute("UPDATE entity_work_state SET priority_num = ?, updated_at = CURRENT_TIMESTAMP WHERE entity_id = ?", (rank, entity_id))
    elif attr_key == "effort":
        num = float(value) if value is not None else None
        conn.execute("UPDATE entity_work_state SET effort_num = ?, updated_at = CURRENT_TIMESTAMP WHERE entity_id = ?", (num, entity_id))
    elif attr_key == "due_at":
        conn.execute("UPDATE entity_work_state SET due_at = ?, updated_at = CURRENT_TIMESTAMP WHERE entity_id = ?", (str(value) if value else None, entity_id))


class EntityGraphRepository:
    """Thread-safe async facade over SQLite entity graph and shared work ledger tables."""

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path

    @run_in_worker_thread
    def upsert_entity(self, **kwargs: Any) -> Dict[str, Any]:
        with get_sync_connection(self.db_path) as conn:
            entity = upsert_entity_locked(conn, **kwargs)
            conn.commit()
            return entity

    @run_in_worker_thread
    def get_entity(self, entity_id: str) -> Optional[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
            return _row_to_entity(row) if row else None

    @run_in_worker_thread
    def find_by_source(self, source_table: str, source_record_id: str) -> Optional[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            row = conn.execute(
                "SELECT * FROM graph_entities WHERE source_table = ? AND source_record_id = ?",
                (source_table, source_record_id),
            ).fetchone()
            return _row_to_entity(row) if row else None

    @run_in_worker_thread
    def search_entities(
        self,
        *,
        query: str = "",
        entity_types: Optional[List[str]] = None,
        limit: int = 30,
    ) -> List[Dict[str, Any]]:
        clean_q = normalize_alias(query)
        clauses = ["e.status = 'active'"]
        params: List[Any] = []
        if entity_types:
            placeholders = ",".join("?" for _ in entity_types)
            clauses.append(f"e.entity_type IN ({placeholders})")
            params.extend(entity_types)
        if clean_q:
            clauses.append(
                "(LOWER(e.display_name) LIKE ? OR EXISTS (SELECT 1 FROM entity_aliases a WHERE a.entity_id = e.id AND a.alias_normalized LIKE ?))"
            )
            like = f"%{clean_q}%"
            params.extend([like, like])
        where = " AND ".join(clauses)
        with get_sync_connection(self.db_path) as conn:
            rows = conn.execute(
                f"SELECT e.* FROM graph_entities e WHERE {where} ORDER BY e.updated_at DESC LIMIT ?",
                (*params, max(1, min(limit, 200))),
            ).fetchall()
            return [_row_to_entity(r) for r in rows]

    @run_in_worker_thread
    def add_alias(self, entity_id: str, alias: str, origin: str = "user") -> Dict[str, Any]:
        norm = normalize_alias(alias)
        if not norm:
            raise EntityGraphError("alias is required")
        with get_sync_connection(self.db_path) as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
                VALUES (?, ?, ?, ?, ?)
                """,
                (str(uuid.uuid4()), entity_id, alias.strip()[:240], norm, origin),
            )
            conn.commit()
            rows = conn.execute("SELECT * FROM entity_aliases WHERE entity_id = ? ORDER BY created_at ASC", (entity_id,)).fetchall()
            return {"entity_id": entity_id, "aliases": [dict(r) for r in rows]}

    @run_in_worker_thread
    def upsert_edge(self, **kwargs: Any) -> Dict[str, Any]:
        with get_sync_connection(self.db_path) as conn:
            edge = upsert_edge_locked(conn, **kwargs)
            conn.commit()
            return edge

    @run_in_worker_thread
    def update_edge_state(
        self,
        *,
        edge_id: str,
        state: str,
        actor: str,
        source_agent_task_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        if state not in ("active", "suggested", "undone", "dismissed"):
            raise EntityGraphError(f"Invalid edge state: {state}")
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute("SELECT * FROM graph_edges WHERE id = ?", (edge_id,)).fetchone()
            if existing is None:
                return None
            if actor == "agent" and existing["last_actor"] == "user":
                raise EntityGraphPermissionError("Cannot modify a user-authored link from an agent.")
            conn.execute(
                "UPDATE graph_edges SET state = ?, last_actor = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (state, actor, edge_id),
            )
            _record_event_locked(
                conn,
                event_kind=f"edge_{state}",
                target_kind="edge",
                target_id=edge_id,
                actor=actor,
                source_agent_task_id=source_agent_task_id,
            )
            conn.commit()
            return _row_to_edge(conn.execute("SELECT * FROM graph_edges WHERE id = ?", (edge_id,)).fetchone())

    @run_in_worker_thread
    def define_entity_type(
        self,
        *,
        type_key: str,
        label: str,
        plural_label: Optional[str] = None,
        description: str = "",
        icon_hint: str = "tag",
        is_hub: bool = True,
        default_layout: str = "table",
    ) -> Dict[str, Any]:
        clean_key = normalize_attr_key(type_key)
        clean_label = (label or "").strip()[:80]
        if not clean_label:
            raise EntityGraphError("label is required for entity type definition.")
        clean_plural = (plural_label or "").strip()[:80] or (
            clean_label if clean_label.endswith("s") else f"{clean_label}s"
        )
        clean_layout = default_layout if default_layout in ("grouped_cards", "table", "force_2d", "constellation_3d") else "table"
        clean_icon = (icon_hint or "tag").strip()[:40] or "tag"
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute(
                "SELECT * FROM entity_type_definitions WHERE type_key = ?",
                (clean_key,),
            ).fetchone()
            if existing is None:
                conn.execute(
                    """
                    INSERT INTO entity_type_definitions (
                        type_key, label, plural_label, description, icon_hint, is_hub, default_layout, is_builtin, status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'active')
                    """,
                    (clean_key, clean_label, clean_plural, (description or "")[:400], clean_icon, 1 if is_hub else 0, clean_layout),
                )
            else:
                conn.execute(
                    """
                    UPDATE entity_type_definitions
                    SET label = ?, plural_label = ?, description = ?, icon_hint = ?,
                        is_hub = ?, default_layout = ?, status = 'active', updated_at = CURRENT_TIMESTAMP
                    WHERE type_key = ?
                    """,
                    (clean_label, clean_plural, (description or "")[:400], clean_icon, 1 if is_hub else 0, clean_layout, clean_key),
                )
            conn.commit()
            row = conn.execute("SELECT * FROM entity_type_definitions WHERE type_key = ?", (clean_key,)).fetchone()
            item = dict(row)
            item["is_hub"] = bool(item["is_hub"])
            item["is_builtin"] = bool(item["is_builtin"])
            return item

    @run_in_worker_thread
    def update_entity_type(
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
    ) -> Optional[Dict[str, Any]]:
        clean_key = normalize_attr_key(type_key)
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute(
                "SELECT * FROM entity_type_definitions WHERE type_key = ?",
                (clean_key,),
            ).fetchone()
            if existing is None:
                return None
            if status is not None and status not in ("active", "archived"):
                raise EntityGraphError(f"Invalid entity type status: {status}")
            if status == "archived" and bool(existing["is_builtin"]):
                raise EntityGraphPermissionError("Built-in entity types cannot be archived.")
            next_label = (label.strip()[:80] if label is not None else existing["label"])
            if not next_label:
                raise EntityGraphError("label cannot be empty.")
            next_plural = (plural_label.strip()[:80] if plural_label is not None else existing["plural_label"]) or next_label
            next_desc = (description[:400] if description is not None else existing["description"])
            next_icon = ((icon_hint or "tag").strip()[:40] if icon_hint is not None else existing["icon_hint"])
            next_hub = (1 if is_hub else 0) if is_hub is not None else int(existing["is_hub"])
            next_layout = (
                default_layout
                if default_layout in ("grouped_cards", "table", "force_2d", "constellation_3d")
                else existing["default_layout"]
            )
            next_status = status if status is not None else existing["status"]
            conn.execute(
                """
                UPDATE entity_type_definitions
                SET label = ?, plural_label = ?, description = ?, icon_hint = ?,
                    is_hub = ?, default_layout = ?, status = ?, updated_at = CURRENT_TIMESTAMP
                WHERE type_key = ?
                """,
                (next_label, next_plural, next_desc, next_icon, next_hub, next_layout, next_status, clean_key),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM entity_type_definitions WHERE type_key = ?", (clean_key,)).fetchone()
            item = dict(row)
            item["is_hub"] = bool(item["is_hub"])
            item["is_builtin"] = bool(item["is_builtin"])
            return item

    @run_in_worker_thread
    def delete_entity(self, entity_id: str) -> Optional[Dict[str, Any]]:
        """Permanently delete a graph entity and all of its edges, aliases, attributes, and work-state projections."""
        clean_id = (entity_id or "").strip()
        if not clean_id:
            return None
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute(
                "SELECT id, entity_type, display_name FROM graph_entities WHERE id = ?",
                (clean_id,),
            ).fetchone()
            if existing is None:
                return None
            edges_deleted = conn.execute(
                "DELETE FROM graph_edges WHERE from_entity_id = ? OR to_entity_id = ?",
                (clean_id, clean_id),
            ).rowcount
            conn.execute("DELETE FROM entity_aliases WHERE entity_id = ?", (clean_id,))
            conn.execute("DELETE FROM entity_attributes WHERE entity_id = ?", (clean_id,))
            conn.execute("DELETE FROM entity_work_state WHERE entity_id = ?", (clean_id,))
            conn.execute("DELETE FROM graph_entities WHERE id = ?", (clean_id,))
            conn.commit()
            return {
                "deleted": True,
                "entity_id": existing["id"],
                "entity_type": existing["entity_type"],
                "display_name": existing["display_name"],
                "edges_deleted": int(edges_deleted or 0),
            }

    @run_in_worker_thread
    def delete_entity_type(self, type_key: str, *, delete_entities: bool = True) -> Optional[Dict[str, Any]]:
        """Permanently delete a custom (non-built-in) entity type definition, its type-scoped fields, and optionally all entities of that type."""
        clean_key = normalize_attr_key(type_key)
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute(
                "SELECT * FROM entity_type_definitions WHERE type_key = ?",
                (clean_key,),
            ).fetchone()
            if existing is None:
                return None
            if bool(existing["is_builtin"]):
                raise EntityGraphPermissionError("Built-in entity types cannot be deleted.")
            entity_ids = [
                str(r[0])
                for r in conn.execute(
                    "SELECT id FROM graph_entities WHERE entity_type = ?",
                    (clean_key,),
                ).fetchall()
            ]
            entities_deleted = 0
            edges_deleted = 0
            if delete_entities and entity_ids:
                ph = ",".join("?" for _ in entity_ids)
                edges_deleted = conn.execute(
                    f"DELETE FROM graph_edges WHERE from_entity_id IN ({ph}) OR to_entity_id IN ({ph})",
                    (*entity_ids, *entity_ids),
                ).rowcount
                conn.execute(f"DELETE FROM entity_aliases WHERE entity_id IN ({ph})", tuple(entity_ids))
                conn.execute(f"DELETE FROM entity_attributes WHERE entity_id IN ({ph})", tuple(entity_ids))
                conn.execute(f"DELETE FROM entity_work_state WHERE entity_id IN ({ph})", tuple(entity_ids))
                entities_deleted = conn.execute(
                    f"DELETE FROM graph_entities WHERE id IN ({ph})",
                    tuple(entity_ids),
                ).rowcount
            attrs_deleted = conn.execute(
                "DELETE FROM attribute_definitions WHERE entity_type = ? AND is_builtin = 0",
                (clean_key,),
            ).rowcount
            conn.execute("DELETE FROM entity_type_definitions WHERE type_key = ?", (clean_key,))
            conn.commit()
            return {
                "deleted": True,
                "type_key": clean_key,
                "label": existing["label"],
                "entities_deleted": int(entities_deleted or 0),
                "edges_deleted": int(edges_deleted or 0),
                "attributes_deleted": int(attrs_deleted or 0),
            }

    @run_in_worker_thread
    def delete_attribute_definition(self, definition_id: str) -> bool:
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute(
                "SELECT * FROM attribute_definitions WHERE id = ?",
                (definition_id,),
            ).fetchone()
            if existing is None:
                return False
            if bool(existing["is_builtin"]) and existing["key"] in SEEDED_ATTRIBUTE_KEYS:
                raise EntityGraphPermissionError("Built-in attribute definitions cannot be deleted.")
            conn.execute("DELETE FROM attribute_definitions WHERE id = ?", (definition_id,))
            conn.commit()
            return True

    @run_in_worker_thread
    def count_attribute_definition_usage(self, definition_id: str) -> Optional[Dict[str, int]]:
        """How many entities hold a value or a link under the definition's key, so a delete can say what it leaves behind. None when the definition does not exist."""
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute("SELECT * FROM attribute_definitions WHERE id = ?", (definition_id,)).fetchone()
            if existing is None:
                return None
            scope = "AND e.entity_type = ?" if existing["entity_type"] else ""
            scope_params: Tuple[Any, ...] = (existing["entity_type"],) if existing["entity_type"] else ()
            if existing["value_type"] == "entity_ref":
                row = conn.execute(
                    f"""
                    SELECT COUNT(DISTINCT g.from_entity_id) FROM graph_edges g
                    JOIN graph_entities e ON e.id = g.from_entity_id
                    WHERE g.edge_type = 'belongs_to' AND g.role = ? AND g.state = 'active' {scope}
                    """,
                    (existing["key"], *scope_params),
                ).fetchone()
            else:
                row = conn.execute(
                    f"""
                    SELECT COUNT(DISTINCT a.entity_id) FROM entity_attributes a
                    JOIN graph_entities e ON e.id = a.entity_id
                    WHERE a.attr_key = ? AND a.state = 'active' {scope}
                    """,
                    (existing["key"], *scope_params),
                ).fetchone()
            return {"entity_count": int(row[0] or 0)}

    @run_in_worker_thread
    def attribute_value_types(self, keys: List[str]) -> Dict[str, str]:
        """The value type of each field key from its definition. A key with no definition is left out."""
        from .attribute_filter_sql import resolve_attribute_value_types

        with get_sync_connection(self.db_path) as conn:
            return resolve_attribute_value_types(conn, keys)

    @run_in_worker_thread
    def update_attribute_definition(self, definition_id: str, **changes: Any) -> Optional[Dict[str, Any]]:
        from .attribute_ops import update_attribute_definition_locked

        with get_sync_connection(self.db_path) as conn:
            updated = update_attribute_definition_locked(conn, definition_id, **changes)
            conn.commit()
            return updated

    @run_in_worker_thread
    def delete_entity_attribute(self, *, entity_id: str, attr_key: str, actor: str = "user") -> Dict[str, int]:
        from .attribute_ops import delete_entity_attribute_locked

        with get_sync_connection(self.db_path) as conn:
            result = delete_entity_attribute_locked(conn, entity_id=entity_id, attr_key=attr_key, actor=actor)
            conn.commit()
            return result

    @run_in_worker_thread
    def bulk_upsert_entities(
        self,
        *,
        items: List[Dict[str, Any]],
        origin: str = "agent_auto",
        actor: str = "agent",
        source_agent_task_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        if len(items) > 100:
            raise EntityGraphError("bulk_upsert_entities is capped at 100 items per call.")
        entities: List[Dict[str, Any]] = []
        edges_created = 0
        with get_sync_connection(self.db_path) as conn:
            for raw in items:
                if not isinstance(raw, dict):
                    continue
                etype = str(raw.get("entity_type") or "").strip().lower()
                dname = str(raw.get("display_name") or "").strip()
                if not etype or not dname:
                    continue
                norm_key = normalize_alias(dname)
                ckey = str(raw.get("canonical_key") or "").strip() or f"{etype}:{norm_key}"
                ent = upsert_entity_locked(
                    conn,
                    entity_type=etype,
                    display_name=dname,
                    canonical_key=ckey,
                    summary=str(raw.get("summary") or ""),
                    origin=origin,
                    actor=actor,
                )
                for alias in raw.get("aliases") or []:
                    norm_a = normalize_alias(str(alias))
                    if norm_a:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            (str(uuid.uuid4()), ent["id"], str(alias).strip()[:240], norm_a, origin),
                        )
                raw_attrs = raw.get("attributes")
                if isinstance(raw_attrs, dict):
                    for ak, av in raw_attrs.items():
                        if av is None:
                            continue
                        clean_ak = normalize_attr_key(str(ak))
                        defn = conn.execute(
                            """
                            SELECT * FROM attribute_definitions
                            WHERE key = ? AND (entity_type = ? OR entity_type IS NULL)
                            ORDER BY CASE WHEN entity_type = ? THEN 0 ELSE 1 END
                            LIMIT 1
                            """,
                            (clean_ak, etype, etype),
                        ).fetchone()
                        if defn is None and actor == "agent":
                            continue
                        vtype = defn["value_type"] if defn is not None else self._infer_value_type(av)
                        tv, nv, dv, bv, jv = self._coerce_typed_columns(vtype, av)
                        existing_attr = conn.execute(
                            "SELECT * FROM entity_attributes WHERE entity_id = ? AND attr_key = ?",
                            (ent["id"], clean_ak),
                        ).fetchone()
                        if existing_attr is not None and actor == "agent" and existing_attr["last_actor"] == "user":
                            continue
                        if existing_attr is None:
                            conn.execute(
                                """
                                INSERT INTO entity_attributes (
                                    id, entity_id, attr_key, value_type, text_value, num_value, date_value, bool_value, json_value,
                                    state, origin, last_actor, confidence, reason, source_agent_task_id
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 0.9, '', ?)
                                """,
                                (str(uuid.uuid4()), ent["id"], clean_ak, vtype, tv, nv, dv, bv, jv, origin, actor, source_agent_task_id),
                            )
                        else:
                            conn.execute(
                                """
                                UPDATE entity_attributes
                                SET value_type = ?, text_value = ?, num_value = ?, date_value = ?, bool_value = ?, json_value = ?,
                                    state = 'active', last_actor = ?, updated_at = CURRENT_TIMESTAMP
                                WHERE id = ?
                                """,
                                (vtype, tv, nv, dv, bv, jv, actor, existing_attr["id"]),
                            )
                        _sync_work_state_attr_projection_locked(conn, entity_id=ent["id"], attr_key=clean_ak, value=av)

                link_ids = raw.get("link_to_entity_ids") or []
                edge_type = str(raw.get("edge_type") or "belongs_to").strip().lower()
                role = str(raw.get("role") or "")
                for target_id in link_ids:
                    tid = str(target_id or "").strip()
                    if not tid or tid == ent["id"]:
                        continue
                    try:
                        upsert_edge_locked(
                            conn,
                            from_entity_id=ent["id"],
                            to_entity_id=tid,
                            edge_type=edge_type,
                            role=role,
                            state="active",
                            origin=origin,
                            actor=actor,
                            confidence=0.9,
                            reason=str(raw.get("reason") or ""),
                            source_agent_task_id=source_agent_task_id,
                        )
                        edges_created += 1
                    except Exception:
                        continue
                entities.append(ent)
            conn.commit()
        return {"entities": entities, "count": len(entities), "edges_created": edges_created}

    @run_in_worker_thread
    def list_entity_type_definitions(self, *, include_archived: bool = False) -> List[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            clause = "" if include_archived else "WHERE status = 'active'"
            rows = conn.execute(
                f"SELECT * FROM entity_type_definitions {clause} ORDER BY is_builtin DESC, label ASC"
            ).fetchall()
            counts = {
                str(r[0]): int(r[1])
                for r in conn.execute(
                    "SELECT entity_type, COUNT(*) FROM graph_entities WHERE status = 'active' GROUP BY entity_type"
                ).fetchall()
            }
            out = []
            for r in rows:
                item = dict(r)
                item["is_hub"] = bool(item["is_hub"])
                item["is_builtin"] = bool(item["is_builtin"])
                item["entity_count"] = counts.get(str(item["type_key"]), 0)
                out.append(item)
            return out

    @run_in_worker_thread
    def define_attribute(
        self,
        *,
        key: str,
        label: str,
        value_type: str,
        entity_type: Optional[str] = None,
        enum_values: Optional[List[str]] = None,
        target_entity_type: Optional[str] = None,
        description: str = "",
    ) -> Dict[str, Any]:
        clean_key = normalize_attr_key(key)
        if value_type not in ATTRIBUTE_VALUE_TYPES:
            raise EntityGraphError(f"Invalid attribute value_type: {value_type}")
        with get_sync_connection(self.db_path) as conn:
            clean_entity_type = _validate_entity_type_locked(conn, entity_type) if entity_type else None
            clean_target_type = _validate_entity_type_locked(conn, target_entity_type) if target_entity_type else None
            existing = conn.execute(
                "SELECT * FROM attribute_definitions WHERE COALESCE(entity_type, '') = ? AND key = ?",
                (clean_entity_type or "", clean_key),
            ).fetchone()
            enum_json = json.dumps(enum_values) if enum_values is not None else None
            if existing is None:
                attr_id = str(uuid.uuid4())
                conn.execute(
                    """
                    INSERT INTO attribute_definitions (
                        id, entity_type, key, label, value_type, enum_values_json, target_entity_type, description, is_builtin
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
                    """,
                    (attr_id, clean_entity_type, clean_key, label.strip()[:80], value_type, enum_json, clean_target_type, description[:400]),
                )
            else:
                conn.execute(
                    """
                    UPDATE attribute_definitions
                    SET label = ?, value_type = ?, enum_values_json = COALESCE(?, enum_values_json),
                        target_entity_type = COALESCE(?, target_entity_type),
                        description = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    """,
                    (label.strip()[:80], value_type, enum_json, clean_target_type, description[:400], existing["id"]),
                )
            conn.commit()
            row = conn.execute(
                "SELECT * FROM attribute_definitions WHERE COALESCE(entity_type, '') = ? AND key = ?",
                (clean_entity_type or "", clean_key),
            ).fetchone()
            result = dict(row)
            result["enum_values"] = json.loads(result.pop("enum_values_json")) if result["enum_values_json"] else None
            result["is_builtin"] = bool(result["is_builtin"])
            result["ui_editable"] = bool(result["ui_editable"])
            result["ui_filterable"] = bool(result["ui_filterable"])
            result["is_protected"] = result["is_builtin"] and result["key"] in SEEDED_ATTRIBUTE_KEYS
            return result

    @run_in_worker_thread
    def list_attribute_definitions(self, *, entity_type: Optional[str] = None) -> List[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            if entity_type:
                clean_et = entity_type.strip().lower()
                rows = conn.execute(
                    """
                    SELECT * FROM attribute_definitions
                    WHERE entity_type IS NULL OR entity_type = ?
                    ORDER BY CASE WHEN entity_type = ? THEN 0 ELSE 1 END, is_builtin DESC, key ASC
                    """,
                    (clean_et, clean_et),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM attribute_definitions ORDER BY is_builtin DESC, COALESCE(entity_type, ''), key ASC"
                ).fetchall()
            out = []
            for row in rows:
                item = dict(row)
                item["enum_values"] = json.loads(item.pop("enum_values_json")) if item["enum_values_json"] else None
                item["is_builtin"] = bool(item["is_builtin"])
                item["ui_editable"] = bool(item["ui_editable"])
                item["ui_filterable"] = bool(item["ui_filterable"])
                item["is_protected"] = item["is_builtin"] and item["key"] in SEEDED_ATTRIBUTE_KEYS
                out.append(item)
            return out

    @run_in_worker_thread
    def set_attribute(
        self,
        *,
        entity_id: str,
        attr_key: str,
        value: Any,
        value_type: Optional[str] = None,
        state: str = "active",
        origin: str = "user",
        actor: str = "user",
        confidence: float = 1.0,
        reason: str = "",
        source_agent_task_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        clean_key = normalize_attr_key(attr_key)
        with get_sync_connection(self.db_path) as conn:
            entity_row = conn.execute(
                "SELECT id, entity_type FROM graph_entities WHERE id = ?",
                (entity_id,),
            ).fetchone()
            if entity_row is None:
                raise EntityGraphError(f"Target entity not found: {entity_id}")
            target_entity_type = str(entity_row["entity_type"])
            defn = conn.execute(
                """
                SELECT * FROM attribute_definitions
                WHERE key = ? AND (entity_type = ? OR entity_type IS NULL)
                ORDER BY CASE WHEN entity_type = ? THEN 0 ELSE 1 END
                LIMIT 1
                """,
                (clean_key, target_entity_type, target_entity_type),
            ).fetchone()
            if defn is None and actor == "agent":
                raise EntityGraphError(
                    f"Attribute '{clean_key}' is not defined for entity type '{target_entity_type}'. Call define_attribute first."
                )
            resolved_type = defn["value_type"] if defn else (value_type or self._infer_value_type(value))
            if resolved_type not in ATTRIBUTE_VALUE_TYPES:
                raise EntityGraphError(f"Unsupported value_type: {resolved_type}")
            if resolved_type == "enum" and defn is not None and defn["enum_values_json"]:
                try:
                    allowed_vals = json.loads(defn["enum_values_json"])
                except Exception:
                    allowed_vals = None
                if isinstance(allowed_vals, list) and allowed_vals:
                    allowed_lower = {str(v).strip().lower() for v in allowed_vals}
                    if str(value).strip().lower() not in allowed_lower:
                        raise EntityGraphError(
                            f"Value '{value}' is not valid for enum attribute '{clean_key}' on '{target_entity_type}'. Allowed: {allowed_vals}"
                        )
            if resolved_type == "entity_ref":
                target_id = str(value).strip()
                if not target_id:
                    raise EntityGraphError("entity_ref attribute requires a target entity id.")
                if defn is not None and defn["target_entity_type"]:
                    ref_row = conn.execute(
                        "SELECT entity_type FROM graph_entities WHERE id = ?",
                        (target_id,),
                    ).fetchone()
                    if ref_row is None:
                        raise EntityGraphError(f"Referenced target entity not found: {target_id}")
                    if str(ref_row["entity_type"]) != str(defn["target_entity_type"]):
                        raise EntityGraphError(
                            f"Attribute '{clean_key}' requires target entity_type '{defn['target_entity_type']}', got '{ref_row['entity_type']}'."
                        )
                edge = upsert_edge_locked(
                    conn,
                    from_entity_id=entity_id,
                    to_entity_id=target_id,
                    edge_type="belongs_to",
                    role=clean_key,
                    state=state,
                    origin=origin,
                    actor=actor,
                    confidence=confidence,
                    reason=reason,
                    source_agent_task_id=source_agent_task_id,
                )
                conn.commit()
                return {"kind": "entity_ref_edge", "attr_key": clean_key, "edge": edge}

            if defn is None:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO attribute_definitions (id, entity_type, key, label, value_type, description, is_builtin)
                    VALUES (?, ?, ?, ?, ?, '', 0)
                    """,
                    (
                        str(uuid.uuid4()),
                        target_entity_type,
                        clean_key,
                        clean_key.replace("_", " ").title(),
                        resolved_type,
                    ),
                )

            existing = conn.execute(
                "SELECT * FROM entity_attributes WHERE entity_id = ? AND attr_key = ?",
                (entity_id, clean_key),
            ).fetchone()
            if existing is not None and actor == "agent" and existing["last_actor"] == "user":
                raise EntityGraphPermissionError(f"Cannot overwrite user-authored attribute '{clean_key}' from an agent.")

            text_val, num_val, date_val, bool_val, json_val = self._coerce_typed_columns(resolved_type, value)
            if existing is None:
                attr_id = str(uuid.uuid4())
                conn.execute(
                    """
                    INSERT INTO entity_attributes (
                        id, entity_id, attr_key, value_type, text_value, num_value, date_value, bool_value, json_value,
                        state, origin, last_actor, confidence, reason, source_agent_task_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        attr_id, entity_id, clean_key, resolved_type,
                        text_val, num_val, date_val, bool_val, json_val,
                        state, origin, actor, float(confidence), (reason or "")[:500], source_agent_task_id,
                    ),
                )
            else:
                attr_id = existing["id"]
                conn.execute(
                    """
                    UPDATE entity_attributes
                    SET value_type = ?, text_value = ?, num_value = ?, date_value = ?, bool_value = ?, json_value = ?,
                        state = ?, origin = ?, last_actor = ?, confidence = ?, reason = ?,
                        source_agent_task_id = COALESCE(?, source_agent_task_id), updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    """,
                    (
                        resolved_type, text_val, num_val, date_val, bool_val, json_val,
                        state, origin, actor, float(confidence), (reason or "")[:500], source_agent_task_id, attr_id,
                    ),
                )
            if state == "active":
                _sync_work_state_attr_projection_locked(conn, entity_id=entity_id, attr_key=clean_key, value=value)
            _record_event_locked(
                conn,
                event_kind="attribute_set",
                target_kind="attribute",
                target_id=attr_id,
                actor=actor,
                source_agent_task_id=source_agent_task_id,
                payload={"entity_id": entity_id, "attr_key": clean_key, "state": state},
            )
            conn.commit()
            return _row_to_attr(conn.execute("SELECT * FROM entity_attributes WHERE id = ?", (attr_id,)).fetchone())

    @run_in_worker_thread
    def update_attribute_state(
        self,
        *,
        attribute_id: str,
        state: str,
        actor: str,
    ) -> Optional[Dict[str, Any]]:
        if state not in ("active", "suggested", "undone", "dismissed"):
            raise EntityGraphError(f"Invalid attribute state: {state}")
        with get_sync_connection(self.db_path) as conn:
            existing = conn.execute("SELECT * FROM entity_attributes WHERE id = ?", (attribute_id,)).fetchone()
            if existing is None:
                return None
            if actor == "agent" and existing["last_actor"] == "user":
                raise EntityGraphPermissionError("Cannot modify a user-authored attribute from an agent.")
            conn.execute(
                "UPDATE entity_attributes SET state = ?, last_actor = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (state, actor, attribute_id),
            )
            _record_event_locked(conn, event_kind=f"attribute_{state}", target_kind="attribute", target_id=attribute_id, actor=actor)
            conn.commit()
            return _row_to_attr(conn.execute("SELECT * FROM entity_attributes WHERE id = ?", (attribute_id,)).fetchone())

    @run_in_worker_thread
    def merge_entities(
        self,
        *,
        source_entity_id: str,
        target_entity_id: str,
        actor: str = "user",
    ) -> Dict[str, Any]:
        from .merge import merge_entities_locked

        with get_sync_connection(self.db_path) as conn:
            result = merge_entities_locked(
                conn,
                source_entity_id=source_entity_id,
                target_entity_id=target_entity_id,
                actor=actor,
            )
            conn.commit()
            return result

    @run_in_worker_thread
    def get_entity_neighborhood(self, entity_id: str, *, include_suggested: bool = True) -> Optional[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            ent = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
            if ent is None:
                return None
            states = ("active", "suggested") if include_suggested else ("active",)
            placeholders = ",".join("?" for _ in states)
            attrs = conn.execute(
                f"SELECT * FROM entity_attributes WHERE entity_id = ? AND state IN ({placeholders}) ORDER BY attr_key ASC",
                (entity_id, *states),
            ).fetchall()
            edges = conn.execute(
                f"""
                SELECT * FROM graph_edges
                WHERE (from_entity_id = ? OR to_entity_id = ?) AND state IN ({placeholders})
                ORDER BY updated_at DESC
                """,
                (entity_id, entity_id, *states),
            ).fetchall()
            neighbor_ids = {
                row["to_entity_id"] if row["from_entity_id"] == entity_id else row["from_entity_id"]
                for row in edges
            }
            neighbors: Dict[str, Dict[str, Any]] = {}
            if neighbor_ids:
                n_placeholders = ",".join("?" for _ in neighbor_ids)
                for n_row in conn.execute(f"SELECT * FROM graph_entities WHERE id IN ({n_placeholders})", tuple(neighbor_ids)).fetchall():
                    neighbors[n_row["id"]] = _row_to_entity(n_row)
            ws = conn.execute("SELECT * FROM entity_work_state WHERE entity_id = ?", (entity_id,)).fetchone()
            return {
                "entity": _row_to_entity(ent),
                "work_state": dict(ws) if ws else None,
                "attributes": [_row_to_attr(a) for a in attrs],
                "edges": [_row_to_edge(e) for e in edges],
                "neighbors": neighbors,
            }

    @staticmethod
    def _row_to_saved_view(row: sqlite3.Row) -> Dict[str, Any]:
        item = dict(row)
        item["spec"] = json.loads(item.pop("spec_json"))
        raw_recipe = item.pop("refresh_recipe_json", None)
        item["refresh_recipe"] = json.loads(raw_recipe) if raw_recipe else None
        item["pinned"] = bool(item["pinned"])
        return item

    @run_in_worker_thread
    def save_view(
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
    ) -> Dict[str, Any]:
        clean_name = (name or "").strip()[:120]
        if not clean_name:
            raise EntityGraphError("View name is required.")
        clean_kind = refresh_kind if refresh_kind in ("none", "local_derived", "external_sync") else "none"
        clean_stale_hours = max(1, min(int(stale_after_hours or 24), 24 * 90))
        recipe_json = json.dumps(refresh_recipe, default=str) if refresh_recipe is not None else None
        with get_sync_connection(self.db_path) as conn:
            vid = view_id or str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO graph_saved_views (
                    id, name, description, spec_json, origin, pinned,
                    refresh_recipe_json, refresh_kind, last_refreshed_at, stale_after_hours
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    description = excluded.description,
                    spec_json = excluded.spec_json,
                    pinned = excluded.pinned,
                    refresh_recipe_json = COALESCE(excluded.refresh_recipe_json, graph_saved_views.refresh_recipe_json),
                    refresh_kind = excluded.refresh_kind,
                    last_refreshed_at = COALESCE(excluded.last_refreshed_at, graph_saved_views.last_refreshed_at),
                    stale_after_hours = excluded.stale_after_hours,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (
                    vid,
                    clean_name,
                    (description or "")[:500],
                    json.dumps(spec, default=str),
                    origin,
                    1 if pinned else 0,
                    recipe_json,
                    clean_kind,
                    last_refreshed_at,
                    clean_stale_hours,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM graph_saved_views WHERE id = ?", (vid,)).fetchone()
            return self._row_to_saved_view(row)

    @run_in_worker_thread
    def get_saved_view(self, view_id: str) -> Optional[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            row = conn.execute("SELECT * FROM graph_saved_views WHERE id = ?", (view_id,)).fetchone()
            return self._row_to_saved_view(row) if row else None

    @run_in_worker_thread
    def list_saved_views(self) -> List[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            rows = conn.execute("SELECT * FROM graph_saved_views ORDER BY pinned DESC, updated_at DESC").fetchall()
            return [self._row_to_saved_view(r) for r in rows]

    @run_in_worker_thread
    def delete_saved_view(self, view_id: str) -> bool:
        with get_sync_connection(self.db_path) as conn:
            cur = conn.execute("DELETE FROM graph_saved_views WHERE id = ?", (view_id,))
            conn.commit()
            return cur.rowcount > 0

    @staticmethod
    def _infer_value_type(value: Any) -> str:
        if isinstance(value, bool):
            return "boolean"
        if isinstance(value, (int, float)):
            return "number"
        if isinstance(value, (dict, list)):
            return "json"
        return "text"

    @staticmethod
    def _coerce_typed_columns(
        value_type: str, value: Any
    ) -> Tuple[Optional[str], Optional[float], Optional[str], Optional[int], Optional[str]]:
        if value_type in ("text", "enum"):
            return str(value).strip(), None, None, None, None
        if value_type == "number":
            return None, float(value), None, None, None
        if value_type == "date":
            return None, None, str(value).strip(), None, None
        if value_type == "boolean":
            return None, None, None, 1 if bool(value) else 0, None
        return None, None, None, None, json.dumps(value, default=str)
