"""Executable multi-agent coordination side effects, incoming foreign annotations, and live shared-checklist hydration."""

from __future__ import annotations

import json
import sqlite3
import uuid
from typing import Any, Dict, List, Optional, Sequence, Set

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    upsert_edge_locked,
    upsert_work_state_locked,
)
from api.services.entity_graph.sync import sync_agent_task_in_tx, sync_checklist_item_in_tx


def _checklist_item_with_owner(conn: sqlite3.Connection, item_id: str) -> Optional[Dict[str, Any]]:
    row = conn.execute(
        """
        SELECT i.*,
               ws.root_task_id AS owner_root_task_id,
               COALESCE(NULLIF(t.title, ''), NULLIF(t.original_prompt, ''), ws.root_task_id) AS owner_task_title
        FROM agent_checklist_items i
        JOIN agent_work_sessions ws ON ws.id = i.session_id
        LEFT JOIN agent_tasks t ON t.id = ws.root_task_id
        WHERE i.id = ?
        """,
        (item_id,),
    ).fetchone()
    return dict(row) if row is not None else None


def _insert_checklist_event(
    conn: sqlite3.Connection,
    *,
    item_id: str,
    session_id: str,
    kind: str,
    actor: str,
    text: str,
    agent_task_id: Optional[str] = None,
) -> None:
    conn.execute(
        """
        INSERT INTO agent_checklist_events (id, item_id, session_id, agent_task_id, kind, actor, text)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            str(uuid.uuid4()),
            item_id,
            session_id,
            agent_task_id,
            kind,
            actor if actor in ("user", "agent", "system") else "user",
            (text or "")[:600],
        ),
    )


def apply_accepted_coordination_edge_sync(
    conn: sqlite3.Connection,
    *,
    edge: Dict[str, Any],
    actor: str = "user",
) -> Dict[str, Any]:
    """Execute durable, reversible workflow side effects when a user accepts a duplicates, handoff_proposed, or supersedes edge."""
    edge_type = str(edge.get("edge_type") or "")
    if edge_type not in ("duplicates", "handoff_proposed", "supersedes"):
        return {"applied": False, "affected_root_task_ids": []}

    from_ent = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (edge["from_entity_id"],)).fetchone()
    to_ent = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (edge["to_entity_id"],)).fetchone()
    if from_ent is None or to_ent is None:
        return {"applied": False, "affected_root_task_ids": []}

    affected_roots: Set[str] = set()
    side_effects: List[str] = []
    reason = str(edge.get("reason") or "").strip()

    if edge_type == "duplicates":
        # Canonical kept item is `to_ent` when it is a checklist_item.
        if to_ent["entity_type"] == "checklist_item" and to_ent["source_record_id"]:
            canonical_item = _checklist_item_with_owner(conn, str(to_ent["source_record_id"]))
            if canonical_item is not None:
                canonical_root = str(canonical_item.get("owner_root_task_id") or "")
                canonical_task_title = str(canonical_item.get("owner_task_title") or "related task")
                if canonical_root:
                    affected_roots.add(canonical_root)

                proposing_root_id: Optional[str] = None
                proposing_task_label = str(from_ent["display_name"] or "Related session")

                if from_ent["entity_type"] == "checklist_item" and from_ent["source_record_id"]:
                    dup_item = _checklist_item_with_owner(conn, str(from_ent["source_record_id"]))
                    if dup_item is not None:
                        proposing_root_id = str(dup_item.get("owner_root_task_id") or "") or None
                        proposing_task_label = str(dup_item.get("owner_task_title") or proposing_task_label)
                        if proposing_root_id:
                            affected_roots.add(proposing_root_id)
                        if str(dup_item.get("status") or "") not in ("done", "dropped"):
                            done_basis = f"Linked to shared checklist item in {canonical_task_title}"[:240]
                            conn.execute(
                                """
                                UPDATE agent_checklist_items
                                SET status = 'dropped',
                                    done_basis = ?,
                                    revision = revision + 1,
                                    updated_at = CURRENT_TIMESTAMP
                                WHERE id = ?
                                """,
                                (done_basis, dup_item["id"]),
                            )
                            upsert_work_state_locked(
                                conn,
                                entity_id=str(from_ent["id"]),
                                work_state="canceled",
                                waiting_on_user=False,
                                owner_session_id=proposing_root_id,
                            )
                            _insert_checklist_event(
                                conn,
                                item_id=str(dup_item["id"]),
                                session_id=str(dup_item["session_id"]),
                                kind="dropped",
                                actor=actor,
                                text=f"Merged as duplicate into '{canonical_item['title']}' ({canonical_task_title}). Both sessions now share the canonical item.",
                            )
                            side_effects.append("dropped_duplicate_item")
                elif from_ent["entity_type"] == "agent_task" and from_ent["source_record_id"]:
                    proposing_root_id = str(from_ent["source_record_id"])
                    affected_roots.add(proposing_root_id)

                # Link proposing agent_task directly to the canonical checklist_item as a shared item.
                if proposing_root_id and proposing_root_id != canonical_root:
                    proposing_task_ent = sync_agent_task_in_tx(
                        conn,
                        root_task_id=proposing_root_id,
                        title=proposing_task_label,
                    )
                    if proposing_task_ent is not None:
                        upsert_edge_locked(
                            conn,
                            from_entity_id=proposing_task_ent["id"],
                            to_entity_id=str(to_ent["id"]),
                            edge_type="relates_to",
                            role="shared_checklist_item",
                            state="active",
                            origin="user",
                            actor=actor,
                            confidence=1.0,
                            reason=reason or f"Shared checklist item with {proposing_task_label}",
                            metadata={
                                "shared_from_edge_id": edge["id"],
                                "proposing_root_task_id": proposing_root_id,
                            },
                        )
                        side_effects.append("linked_shared_checklist_item")

                _insert_checklist_event(
                    conn,
                    item_id=str(canonical_item["id"]),
                    session_id=str(canonical_item["session_id"]),
                    kind="note",
                    actor=actor,
                    text=f"Now shared with '{proposing_task_label}' via Work Ledger." + (f" ({reason})" if reason else ""),
                )
                side_effects.append("annotated_canonical_item")

    elif edge_type == "handoff_proposed":
        from_label = str(from_ent["display_name"] or "Related session")
        if to_ent["entity_type"] == "checklist_item" and to_ent["source_record_id"]:
            target_item = _checklist_item_with_owner(conn, str(to_ent["source_record_id"]))
            if target_item is not None:
                if target_item.get("owner_root_task_id"):
                    affected_roots.add(str(target_item["owner_root_task_id"]))
                _insert_checklist_event(
                    conn,
                    item_id=str(target_item["id"]),
                    session_id=str(target_item["session_id"]),
                    kind="note",
                    actor=actor,
                    text=f"Accepted handoff from '{from_label}'" + (f": {reason}" if reason else "."),
                )
                side_effects.append("annotated_handoff_target_item")
        elif to_ent["entity_type"] == "agent_task" and to_ent["source_record_id"]:
            target_root = str(to_ent["source_record_id"])
            affected_roots.add(target_root)
            ws = conn.execute(
                "SELECT id FROM agent_work_sessions WHERE root_task_id = ? ORDER BY updated_at DESC LIMIT 1",
                (target_root,),
            ).fetchone()
            if ws is not None:
                session_id = str(ws["id"])
                conn.execute(
                    "INSERT OR IGNORE INTO agent_checklists (session_id) VALUES (?)",
                    (session_id,),
                )
                max_order_row = conn.execute(
                    "SELECT COALESCE(MAX(sort_order), -1) AS mx FROM agent_checklist_items WHERE session_id = ?",
                    (session_id,),
                ).fetchone()
                next_order = int(max_order_row["mx"]) + 1 if max_order_row else 0
                new_item_id = str(uuid.uuid4())
                title = (reason[:160] if reason else f"Handoff from {from_label}"[:160]).strip()
                detail = f"Accepted handoff from '{from_label}' via Work Ledger."
                conn.execute(
                    """
                    INSERT INTO agent_checklist_items (
                        id, session_id, origin, title, detail, status, sort_order, revision
                    ) VALUES (?, ?, 'user', ?, ?, 'pending', ?, 1)
                    """,
                    (new_item_id, session_id, title, detail, next_order),
                )
                _insert_checklist_event(
                    conn,
                    item_id=new_item_id,
                    session_id=session_id,
                    kind="created",
                    actor=actor,
                    text=detail,
                )
                new_row = conn.execute("SELECT * FROM agent_checklist_items WHERE id = ?", (new_item_id,)).fetchone()
                if new_row is not None:
                    sync_checklist_item_in_tx(conn, item=dict(new_row), session_id=session_id)
                side_effects.append("created_handoff_checklist_item")

    elif edge_type == "supersedes":
        from_label = str(from_ent["display_name"] or "Related work")
        to_label = str(to_ent["display_name"] or "Superseded work")
        for ent, note_text in (
            (to_ent, f"Marked superseded by '{from_label}' via Work Ledger." + (f" ({reason})" if reason else "")),
            (from_ent, f"Marked as superseding '{to_label}' via Work Ledger." + (f" ({reason})" if reason else "")),
        ):
            if ent["entity_type"] == "checklist_item" and ent["source_record_id"]:
                item = _checklist_item_with_owner(conn, str(ent["source_record_id"]))
                if item is not None:
                    if item.get("owner_root_task_id"):
                        affected_roots.add(str(item["owner_root_task_id"]))
                    _insert_checklist_event(
                        conn,
                        item_id=str(item["id"]),
                        session_id=str(item["session_id"]),
                        kind="note",
                        actor=actor,
                        text=note_text,
                    )
                    side_effects.append("annotated_supersedes_item")

    return {
        "applied": bool(side_effects),
        "side_effects": side_effects,
        "affected_root_task_ids": sorted(affected_roots),
    }


def fetch_incoming_annotations_sync(
    conn: sqlite3.Connection,
    *,
    target_entity_ids: Sequence[str],
) -> List[Dict[str, Any]]:
    """Fetch active incoming foreign annotations targeting any of target_entity_ids."""
    ids = [str(eid) for eid in target_entity_ids if eid]
    if not ids:
        return []
    ph = ",".join("?" for _ in ids)
    rows = conn.execute(
        f"""
        SELECT e.id, e.from_entity_id, e.to_entity_id, e.reason, e.source_agent_task_id, e.created_at,
               src.display_name AS from_display_name,
               src.entity_type AS from_entity_type,
               src.source_record_id AS from_source_record_id,
               tgt.entity_type AS target_entity_type,
               tgt.source_record_id AS target_source_record_id,
               tgt.display_name AS target_display_name
        FROM graph_edges e
        JOIN graph_entities src ON src.id = e.from_entity_id
        JOIN graph_entities tgt ON tgt.id = e.to_entity_id
        WHERE e.to_entity_id IN ({ph})
          AND e.edge_type = 'annotates'
          AND e.state = 'active'
          AND src.status = 'active'
        ORDER BY e.created_at DESC
        LIMIT 40
        """,
        tuple(ids),
    ).fetchall()
    results: List[Dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item["target_checklist_item_id"] = (
            str(row["target_source_record_id"])
            if row["target_entity_type"] == "checklist_item" and row["target_source_record_id"]
            else None
        )
        item["from_root_task_id"] = (
            str(row["from_source_record_id"])
            if row["from_entity_type"] == "agent_task" and row["from_source_record_id"]
            else row["source_agent_task_id"]
        )
        results.append(item)
    return results


def fetch_shared_checklist_items_sync(
    conn: sqlite3.Connection,
    *,
    task_entity_id: str,
    own_checklist_entity_ids: Sequence[str] = (),
) -> tuple[List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    """Return (shared_checklist_items linked to this task, shared_with_tasks keyed by this task's owned checklist_item source_record_id)."""
    # 1. Foreign canonical checklist items shared WITH this task.
    shared_rows = conn.execute(
        """
        SELECT e.id AS edge_id,
               c_ent.id AS checklist_entity_id,
               c_ent.source_record_id AS item_id,
               i.title, i.detail, i.status, i.note, i.waiting_on, i.decision_json, i.proposal_json, i.updated_at,
               ws.root_task_id AS owner_root_task_id,
               COALESCE(NULLIF(t.title, ''), NULLIF(t.original_prompt, ''), ws.root_task_id) AS owner_task_title
        FROM graph_edges e
        JOIN graph_entities c_ent ON c_ent.id = e.to_entity_id
        JOIN agent_checklist_items i ON i.id = c_ent.source_record_id
        JOIN agent_work_sessions ws ON ws.id = i.session_id
        LEFT JOIN agent_tasks t ON t.id = ws.root_task_id
        WHERE e.from_entity_id = ?
          AND e.edge_type = 'relates_to'
          AND e.role = 'shared_checklist_item'
          AND e.state = 'active'
          AND c_ent.entity_type = 'checklist_item'
          AND c_ent.status = 'active'
          AND i.archived_at IS NULL
        ORDER BY i.updated_at DESC
        LIMIT 25
        """,
        (task_entity_id,),
    ).fetchall()

    shared_items: List[Dict[str, Any]] = []
    for row in shared_rows:
        item_id = str(row["item_id"])
        latest_evt = conn.execute(
            """
            SELECT kind, actor, text, created_at
            FROM agent_checklist_events
            WHERE item_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """,
            (item_id,),
        ).fetchone()
        has_pending_decision = False
        if row["proposal_json"] and not row["decision_json"]:
            try:
                parsed = json.loads(row["proposal_json"])
                has_pending_decision = bool(parsed)
            except Exception:
                has_pending_decision = False
        shared_items.append(
            {
                "edge_id": str(row["edge_id"]),
                "checklist_entity_id": str(row["checklist_entity_id"]),
                "item_id": item_id,
                "title": str(row["title"] or ""),
                "detail": str(row["detail"] or ""),
                "status": str(row["status"] or "pending"),
                "note": str(row["note"] or ""),
                "waiting_on": str(row["waiting_on"] or ""),
                "has_pending_decision": has_pending_decision,
                "owner_root_task_id": str(row["owner_root_task_id"] or ""),
                "owner_task_title": str(row["owner_task_title"] or ""),
                "latest_event_text": str(latest_evt["text"]) if latest_evt else "",
                "latest_event_at": str(latest_evt["created_at"]) if latest_evt else "",
                "updated_at": str(row["updated_at"] or ""),
            }
        )

    # 2. Other sessions sharing THIS task's own checklist items.
    shared_with_tasks: Dict[str, List[Dict[str, Any]]] = {}
    own_ids = [str(eid) for eid in own_checklist_entity_ids if eid]
    if own_ids:
        ph = ",".join("?" for _ in own_ids)
        peer_rows = conn.execute(
            f"""
            SELECT c_ent.source_record_id AS item_id,
                   t_ent.id AS task_entity_id,
                   t_ent.source_record_id AS root_task_id,
                   t_ent.display_name AS task_title
            FROM graph_edges e
            JOIN graph_entities c_ent ON c_ent.id = e.to_entity_id
            JOIN graph_entities t_ent ON t_ent.id = e.from_entity_id
            WHERE e.to_entity_id IN ({ph})
              AND e.edge_type = 'relates_to'
              AND e.role = 'shared_checklist_item'
              AND e.state = 'active'
              AND t_ent.entity_type = 'agent_task'
              AND t_ent.status = 'active'
            """,
            tuple(own_ids),
        ).fetchall()
        for prow in peer_rows:
            iid = str(prow["item_id"] or "")
            if not iid:
                continue
            shared_with_tasks.setdefault(iid, []).append(
                {
                    "task_entity_id": str(prow["task_entity_id"]),
                    "root_task_id": str(prow["root_task_id"] or ""),
                    "task_title": str(prow["task_title"] or ""),
                }
            )

    return shared_items, shared_with_tasks
