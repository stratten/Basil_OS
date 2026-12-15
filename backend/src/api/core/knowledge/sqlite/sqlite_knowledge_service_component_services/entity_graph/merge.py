"""Atomic entity merge and deduplication for the Global Entity Graph."""

from __future__ import annotations

import sqlite3
import uuid
from typing import Any, Dict, List, Set

from .repository import (
    EntityGraphError,
    _record_event_locked,
    _row_to_entity,
    normalize_alias,
)

# Primary source-table work items cannot be merged into another entity via merge_entities;
# conceptual, contact, and external-anchor entities can be merged safely.
_NON_MERGEABLE_WORK_TYPES = frozenset(
    {"agent_task", "checklist_item", "todo", "meeting", "conversation"}
)

_STATE_RANK = {"active": 3, "suggested": 2, "dismissed": 1, "undone": 0}


def _follow_live_entity_locked(conn: sqlite3.Connection, entity_id: str) -> sqlite3.Row:
    """Resolve an entity ID through any existing merged_into_entity_id chain."""
    seen: Set[str] = set()
    current_id = entity_id
    while current_id and current_id not in seen:
        seen.add(current_id)
        row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (current_id,)).fetchone()
        if row is None:
            raise EntityGraphError(f"Entity not found: {current_id}")
        merged_into = row["merged_into_entity_id"]
        if not merged_into:
            return row
        current_id = str(merged_into)
    raise EntityGraphError(f"Cyclic merge chain detected for entity: {entity_id}")


def _edge_strength(row: sqlite3.Row) -> tuple[int, int, float]:
    """Compare two colliding edges: user-authored > state rank > confidence."""
    actor_rank = 2 if row["last_actor"] == "user" else (1 if row["last_actor"] == "system" else 0)
    state_rank = _STATE_RANK.get(str(row["state"] or ""), 0)
    confidence = float(row["confidence"] or 0.0)
    return (actor_rank, state_rank, confidence)


def merge_entities_locked(
    conn: sqlite3.Connection,
    *,
    source_entity_id: str,
    target_entity_id: str,
    actor: str = "user",
) -> Dict[str, Any]:
    """Atomically merge source_entity_id into target_entity_id inside an active transaction.

    Transfers aliases, redirects and deduplicates edges (preserving user-authored/stronger edges and dropping self-loops), copies non-colliding attributes, tombstones the source entity, logs a graph event, and returns the merged target plus affected agent_task IDs for FTS reindexing.
    """
    if not source_entity_id or not target_entity_id:
        raise EntityGraphError("Both source_entity_id and target_entity_id are required.")

    src = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (source_entity_id,)).fetchone()
    if src is None:
        raise EntityGraphError(f"Source entity not found: {source_entity_id}")
    if src["merged_into_entity_id"]:
        raise EntityGraphError(f"Source entity {source_entity_id} has already been merged.")
    if str(src["entity_type"]) in _NON_MERGEABLE_WORK_TYPES:
        raise EntityGraphError(
            f"Cannot merge primary work entity of type '{src['entity_type']}'. Use duplicate/handoff proposals for work items."
        )

    dst = _follow_live_entity_locked(conn, target_entity_id)
    dst_id = str(dst["id"])
    src_id = str(src["id"])
    if src_id == dst_id:
        raise EntityGraphError("Cannot merge an entity into itself.")
    if str(dst["entity_type"]) in _NON_MERGEABLE_WORK_TYPES:
        raise EntityGraphError(
            f"Cannot merge into primary work entity of type '{dst['entity_type']}'."
        )

    # 1. Transfer aliases plus source display_name onto target.
    aliases_transferred = 0
    src_aliases = conn.execute(
        "SELECT alias, alias_normalized, origin FROM entity_aliases WHERE entity_id = ?",
        (src_id,),
    ).fetchall()
    alias_pairs: List[tuple[str, str, str]] = [
        (str(r["alias"]), str(r["alias_normalized"]), str(r["origin"] or "user"))
        for r in src_aliases
    ]
    src_name = str(src["display_name"] or "").strip()
    if src_name:
        alias_pairs.append((src_name, normalize_alias(src_name), actor))

    for alias_raw, alias_norm, origin in alias_pairs:
        if not alias_norm:
            continue
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
            VALUES (?, ?, ?, ?, ?)
            """,
            (str(uuid.uuid4()), dst_id, alias_raw[:240], alias_norm, origin if origin in ("system", "user", "agent_auto", "agent_suggested") else "user"),
        )
        aliases_transferred += cur.rowcount

    # 2. Redirect incoming and outgoing edges, deduplicating colliding tuples and dropping self-loops.
    edges_moved = 0
    edges_deduplicated = 0
    self_loops_dropped = 0
    affected_entity_ids: Set[str] = {dst_id}

    src_edges = conn.execute(
        "SELECT * FROM graph_edges WHERE from_entity_id = ? OR to_entity_id = ?",
        (src_id, src_id),
    ).fetchall()

    for edge in src_edges:
        edge_id = str(edge["id"])
        new_from = dst_id if str(edge["from_entity_id"]) == src_id else str(edge["from_entity_id"])
        new_to = dst_id if str(edge["to_entity_id"]) == src_id else str(edge["to_entity_id"])
        affected_entity_ids.add(new_from)
        affected_entity_ids.add(new_to)

        if new_from == new_to:
            conn.execute("DELETE FROM graph_edges WHERE id = ?", (edge_id,))
            self_loops_dropped += 1
            continue

        existing = conn.execute(
            """
            SELECT * FROM graph_edges
            WHERE from_entity_id = ? AND to_entity_id = ? AND edge_type = ? AND role = ? AND id != ?
            """,
            (new_from, new_to, edge["edge_type"], edge["role"], edge_id),
        ).fetchone()

        if existing is not None:
            if _edge_strength(edge) > _edge_strength(existing):
                conn.execute("DELETE FROM graph_edges WHERE id = ?", (existing["id"],))
                conn.execute(
                    """
                    UPDATE graph_edges
                    SET from_entity_id = ?, to_entity_id = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    """,
                    (new_from, new_to, edge_id),
                )
            else:
                conn.execute("DELETE FROM graph_edges WHERE id = ?", (edge_id,))
            edges_deduplicated += 1
        else:
            conn.execute(
                """
                UPDATE graph_edges
                SET from_entity_id = ?, to_entity_id = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (new_from, new_to, edge_id),
            )
            edges_moved += 1

    # 3. Transfer non-colliding attributes from source onto target.
    attrs_transferred = 0
    src_attrs = conn.execute(
        "SELECT * FROM entity_attributes WHERE entity_id = ?",
        (src_id,),
    ).fetchall()
    for attr in src_attrs:
        existing_attr = conn.execute(
            "SELECT id FROM entity_attributes WHERE entity_id = ? AND attr_key = ?",
            (dst_id, attr["attr_key"]),
        ).fetchone()
        if existing_attr is None:
            conn.execute(
                """
                UPDATE entity_attributes
                SET entity_id = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (dst_id, attr["id"]),
            )
            attrs_transferred += 1

    # 4. Tombstone source entity and repoint any older tombstones pointing at source.
    conn.execute(
        """
        UPDATE graph_entities
        SET merged_into_entity_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE merged_into_entity_id = ?
        """,
        (dst_id, src_id),
    )
    conn.execute(
        """
        UPDATE graph_entities
        SET status = 'merged', merged_into_entity_id = ?, last_actor = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        """,
        (dst_id, actor if actor in ("system", "user", "agent") else "user", src_id),
    )

    _record_event_locked(
        conn,
        event_kind="entity_merged",
        target_kind="entity",
        target_id=dst_id,
        actor=actor,
        payload={
            "source_entity_id": src_id,
            "source_display_name": src_name,
            "target_entity_id": dst_id,
            "aliases_transferred": aliases_transferred,
            "edges_moved": edges_moved,
            "edges_deduplicated": edges_deduplicated,
            "self_loops_dropped": self_loops_dropped,
            "attrs_transferred": attrs_transferred,
        },
    )

    # Identify affected root_task_ids for FTS refresh.
    affected_task_ids: List[str] = []
    if affected_entity_ids:
        ph = ",".join("?" for _ in affected_entity_ids)
        rows = conn.execute(
            f"""
            SELECT DISTINCT source_record_id FROM graph_entities
            WHERE id IN ({ph}) AND entity_type = 'agent_task' AND source_record_id IS NOT NULL
            """,
            tuple(affected_entity_ids),
        ).fetchall()
        affected_task_ids = [str(r["source_record_id"]) for r in rows]

    updated_dst = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (dst_id,)).fetchone()
    return {
        "target_entity": _row_to_entity(updated_dst),
        "source_entity_id": src_id,
        "aliases_transferred": aliases_transferred,
        "edges_moved": edges_moved,
        "edges_deduplicated": edges_deduplicated,
        "self_loops_dropped": self_loops_dropped,
        "attrs_transferred": attrs_transferred,
        "affected_task_ids": affected_task_ids,
    }
