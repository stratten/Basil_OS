"""Synchronous in-transaction projection hooks mapping Basil primary records onto graph_entities, graph_edges, and entity_work_state."""

from __future__ import annotations

import logging
import sqlite3
from typing import Any, Dict, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    normalize_alias,
    upsert_edge_locked,
    upsert_entity_locked,
    upsert_work_state_locked,
)
from api.services.entity_graph.canonical_refs import (
    canonicalize_local_file_path,
    extract_non_personal_domain,
    normalize_external_canonical_key,
    normalize_external_ref,
    sanitize_contact_identity,
)

logger = logging.getLogger(__name__)

_CHECKLIST_STATUS_TO_WORK_STATE = {
    "pending": "open",
    "in_progress": "in_progress",
    "waiting_user": "waiting_user",
    "waiting_external": "waiting_external",
    "done": "done",
    "dropped": "canceled",
}

_TODO_STATUS_TO_WORK_STATE = {
    "pending": "open",
    "proposed": "open",
    "accepted": "open",
    "in_progress": "in_progress",
    "blocked": "waiting_user",
    "completed": "done",
    "dismissed": "canceled",
    "canceled": "canceled",
}

_TODO_PRIORITY_NUM = {"low": 1.0, "normal": 2.0, "medium": 2.0, "high": 3.0, "urgent": 4.0}


def _graph_tables_ready(conn: sqlite3.Connection) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_entities'"
    ).fetchone()
    return row is not None


def _add_entity_alias_locked(
    conn: sqlite3.Connection,
    *,
    entity_id: str,
    alias: str,
    origin: str = "system",
) -> None:
    clean_alias = (alias or "").strip()[:240]
    norm = normalize_alias(clean_alias)
    if not clean_alias or not norm:
        return
    import uuid

    conn.execute(
        """
        INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
        VALUES (?, ?, ?, ?, ?)
        """,
        (str(uuid.uuid4()), entity_id, clean_alias, norm, origin),
    )


def _upsert_external_record_locked(
    conn: sqlite3.Connection,
    *,
    source_system: str,
    ref_kind: str = "",
    external_id: str,
    source_scope: str = "",
    label: str = "",
    open_url: str = "",
) -> Optional[Dict[str, Any]]:
    norm = normalize_external_ref(
        source_system=source_system,
        ref_kind=ref_kind,
        external_id=external_id,
        source_scope=source_scope,
        label=label,
        open_url=open_url,
    )
    if norm is None:
        return None
    entity = upsert_entity_locked(
        conn,
        entity_type="external_record",
        display_name=norm.display_label or norm.canonical_key,
        canonical_key=norm.canonical_key,
        origin="system",
        actor="system",
        metadata={
            "source_system": norm.source_system,
            "source_scope": norm.source_scope,
            "ref_kind": norm.ref_kind,
            "external_id": norm.external_id,
            "open_url": norm.open_url,
        },
    )
    # Also attach the raw external_id and legacy source-kind key as aliases for lookup/recall.
    _add_entity_alias_locked(conn, entity_id=entity["id"], alias=norm.canonical_key, origin="system")
    if norm.display_label:
        _add_entity_alias_locked(conn, entity_id=entity["id"], alias=norm.display_label, origin="system")
    return entity


def sync_agent_task_in_tx(
    conn: sqlite3.Connection,
    *,
    root_task_id: str,
    title: str,
    status: str = "in_progress",
    summary: str = "",
) -> Optional[Dict[str, Any]]:
    if not root_task_id or not _graph_tables_ready(conn):
        return None
    st_row = conn.execute(
        "SELECT session_type FROM agent_tasks WHERE id = ?",
        (root_task_id,),
    ).fetchone()
    if st_row is not None and str(st_row["session_type"] or "") == "surface_steering":
        return None
    entity = upsert_entity_locked(
        conn,
        entity_type="agent_task",
        display_name=(title or f"Task {root_task_id[:8]}").strip(),
        source_table="agent_tasks",
        source_record_id=root_task_id,
        summary=summary,
        origin="system",
        actor="system",
        metadata={"root_task_id": root_task_id, "task_status": status},
    )
    work_state = (
        "archived"
        if status == "archived"
        else ("done" if status in ("completed", "done") else ("canceled" if status in ("canceled", "failed") else "in_progress"))
    )
    upsert_work_state_locked(
        conn,
        entity_id=entity["id"],
        work_state=work_state,
        waiting_on_user=status in ("awaiting_input", "waiting_user"),
        owner_session_id=root_task_id,
    )
    return entity


def sync_checklist_item_in_tx(
    conn: sqlite3.Connection,
    *,
    item: Dict[str, Any],
    session_id: str,
) -> Optional[Dict[str, Any]]:
    if not item or not _graph_tables_ready(conn):
        return None
    item_id = str(item["id"])
    status = str(item.get("status") or "pending")
    archived = bool(item.get("archived_at"))
    work_state = "archived" if archived else _CHECKLIST_STATUS_TO_WORK_STATE.get(status, "open")
    entity = upsert_entity_locked(
        conn,
        entity_type="checklist_item",
        display_name=str(item.get("title") or f"Checklist item {item_id[:8]}"),
        source_table="agent_checklist_items",
        source_record_id=item_id,
        summary=str(item.get("detail") or ""),
        origin="system",
        actor="system",
        metadata={
            "session_id": session_id,
            "status": status,
            "waiting_on": item.get("waiting_on") or "",
        },
    )
    ws_row = conn.execute(
        "SELECT root_task_id FROM agent_work_sessions WHERE id = ?",
        (session_id,),
    ).fetchone()
    owner_root_id = str(ws_row["root_task_id"]) if ws_row and ws_row["root_task_id"] else session_id
    upsert_work_state_locked(
        conn,
        entity_id=entity["id"],
        work_state=work_state,
        waiting_on_user=(work_state == "waiting_user"),
        owner_session_id=owner_root_id,
    )
    task_row = conn.execute(
        "SELECT id, COALESCE(NULLIF(title, ''), NULLIF(original_prompt, ''), id) AS label, status FROM agent_tasks WHERE id = ?",
        (owner_root_id,),
    ).fetchone()
    task_entity = sync_agent_task_in_tx(
        conn,
        root_task_id=owner_root_id,
        title=task_row["label"] if task_row else f"Task {owner_root_id[:8]}",
        status=task_row["status"] if task_row else "in_progress",
    )
    if task_entity is not None:
        upsert_edge_locked(
            conn,
            from_entity_id=entity["id"],
            to_entity_id=task_entity["id"],
            edge_type="belongs_to",
            role="session",
            origin="system",
            actor="system",
        )
    for ref in item.get("refs") or []:
        sync_checklist_ref_in_tx(conn, item_entity_id=entity["id"], ref=ref)
    return entity


def sync_checklist_ref_in_tx(
    conn: sqlite3.Connection,
    *,
    item_entity_id: str,
    ref: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    if not ref or not _graph_tables_ready(conn):
        return None
    ext_id = str(ref.get("external_id") or "").strip()
    if not ext_id:
        return None
    ext_entity = _upsert_external_record_locked(
        conn,
        source_system=str(ref.get("source_system") or "external").strip(),
        ref_kind=str(ref.get("ref_kind") or "").strip(),
        external_id=ext_id,
        source_scope=str(ref.get("source_scope") or "").strip(),
        label=str(ref.get("label") or "").strip(),
        open_url=str(ref.get("open_url") or "").strip(),
    )
    if ext_entity is None:
        return None
    upsert_edge_locked(
        conn,
        from_entity_id=item_entity_id,
        to_entity_id=ext_entity["id"],
        edge_type="touches",
        role=str(ref.get("role") or "subject")[:64],
        origin="system",
        actor="system",
    )
    return ext_entity


def sync_todo_item_in_tx(
    conn: sqlite3.Connection,
    *,
    todo_row: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    if not todo_row or not _graph_tables_ready(conn):
        return None
    todo_id = str(todo_row["id"])
    status = str(todo_row.get("status") or "pending").lower()
    work_state = _TODO_STATUS_TO_WORK_STATE.get(status, "open")
    priority_raw = str(todo_row.get("priority") or "").lower()
    entity = upsert_entity_locked(
        conn,
        entity_type="todo",
        display_name=str(todo_row.get("title") or f"To-Do {todo_id[:8]}"),
        source_table="todo_items",
        source_record_id=todo_id,
        summary=str(todo_row.get("description") or todo_row.get("notes") or "")[:1000],
        origin="system",
        actor="system",
        metadata={"status": status, "priority": priority_raw},
    )
    upsert_work_state_locked(
        conn,
        entity_id=entity["id"],
        work_state=work_state,
        waiting_on_user=(work_state == "waiting_user"),
        priority_num=_TODO_PRIORITY_NUM.get(priority_raw),
        due_at=todo_row.get("due_at"),
    )
    return entity


def sync_todo_source_in_tx(
    conn: sqlite3.Connection,
    *,
    todo_entity_id: str,
    source_kind: str,
    source_id: str,
    label: str = "",
    source_locator: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    if not source_kind or not source_id or not _graph_tables_ready(conn):
        return None
    kind_lower = source_kind.strip().lower()
    locator = source_locator if isinstance(source_locator, dict) else {}
    target: Optional[Dict[str, Any]] = None

    if kind_lower in ("meeting", "meeting_analysis_proposal", "meeting_companion_proposal"):
        raw_meeting_id = str(locator.get("meeting_id") or source_id.split(":", 1)[0]).strip()
        if raw_meeting_id:
            try:
                from api.routes.meetings.meeting_grouping import resolve_representative_meeting_id

                rep_meeting_id = resolve_representative_meeting_id(raw_meeting_id)
            except Exception:
                rep_meeting_id = raw_meeting_id
            meeting_name = str(locator.get("meeting_name") or label or f"Meeting {rep_meeting_id[:8]}")
            target = sync_meeting_in_tx(conn, meeting_id=rep_meeting_id, name=meeting_name)
    elif kind_lower == "conversation":
        conv_id = str(locator.get("conversation_id") or source_id.split(":", 1)[0]).strip()
        target = sync_conversation_in_tx(conn, conversation_id=conv_id, title=label or f"Conversation {conv_id[:8]}")
    elif kind_lower in ("agent_task", "agent_task_chain", "agent_task_tool"):
        raw_task_id = str(locator.get("root_task_id") or locator.get("agent_task_id") or source_id.split(":", 1)[0]).strip()
        if raw_task_id:
            task_row = conn.execute(
                "SELECT COALESCE(NULLIF(root_task_id, ''), id) AS root_id, COALESCE(NULLIF(title, ''), NULLIF(original_prompt, ''), id) AS label, status FROM agent_tasks WHERE id = ?",
                (raw_task_id,),
            ).fetchone()
            root_id = str(task_row["root_id"]) if task_row else raw_task_id
            task_label = str(task_row["label"]) if task_row else (label or f"Task {root_id[:8]}")
            task_status = str(task_row["status"]) if task_row else "in_progress"
            target = sync_agent_task_in_tx(conn, root_task_id=root_id, title=task_label, status=task_status)
    else:
        target = _upsert_external_record_locked(
            conn,
            source_system=kind_lower,
            ref_kind=str(locator.get("ref_kind") or "").strip(),
            external_id=str(locator.get("external_id") or source_id).strip(),
            source_scope=str(locator.get("source_scope") or "").strip(),
            label=label,
            open_url=str(locator.get("open_url") or locator.get("url") or "").strip(),
        )

    if target is not None:
        upsert_edge_locked(
            conn,
            from_entity_id=todo_entity_id,
            to_entity_id=target["id"],
            edge_type="derived_from",
            role=kind_lower[:64],
            origin="system",
            actor="system",
        )
    return target


def sync_todo_reference_in_tx(
    conn: sqlite3.Connection,
    *,
    todo_entity_id: str,
    path: str,
    label: str = "",
) -> Optional[Dict[str, Any]]:
    """Project a To-Do local file/folder reference onto a canonical external_record entity."""
    clean_path = (path or "").strip()
    if not todo_entity_id or not clean_path or not _graph_tables_ready(conn):
        return None
    ext_entity = _upsert_external_record_locked(
        conn,
        source_system="file",
        ref_kind="path",
        external_id=clean_path,
        label=label,
    )
    if ext_entity is None:
        return None
    upsert_edge_locked(
        conn,
        from_entity_id=todo_entity_id,
        to_entity_id=ext_entity["id"],
        edge_type="touches",
        role="reference",
        origin="system",
        actor="system",
    )
    return ext_entity


def unlink_todo_reference_in_tx(
    conn: sqlite3.Connection,
    *,
    todo_id: str,
    path: str,
) -> bool:
    """Remove the system-created touches edge when a To-Do reference path is removed."""
    clean_path = (path or "").strip()
    if not todo_id or not clean_path or not _graph_tables_ready(conn):
        return False
    todo_ent = conn.execute(
        "SELECT id FROM graph_entities WHERE source_table = 'todo_items' AND source_record_id = ?",
        (todo_id,),
    ).fetchone()
    if todo_ent is None:
        return False
    canonical_key = normalize_external_canonical_key(
        source_system="file",
        ref_kind="path",
        external_id=clean_path,
    )
    ext_ent = conn.execute(
        "SELECT id FROM graph_entities WHERE entity_type = 'external_record' AND canonical_key = ?",
        (canonical_key,),
    ).fetchone()
    if ext_ent is None:
        return False
    cursor = conn.execute(
        """
        DELETE FROM graph_edges
        WHERE from_entity_id = ? AND to_entity_id = ? AND edge_type = 'touches' AND role = 'reference' AND origin = 'system'
        """,
        (str(todo_ent["id"]), str(ext_ent["id"])),
    )
    return cursor.rowcount > 0


def sync_meeting_in_tx(
    conn: sqlite3.Connection,
    *,
    meeting_id: str,
    name: str,
    purpose: str = "",
    participants: str = "",
    replace_sibling_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    if not meeting_id or not _graph_tables_ready(conn):
        return None
    entity = upsert_entity_locked(
        conn,
        entity_type="meeting",
        display_name=(name or f"Meeting {meeting_id[:8]}").strip(),
        source_table="meetings",
        source_record_id=meeting_id,
        summary=purpose[:1000],
        origin="system",
        actor="system",
        metadata={"meeting_id": meeting_id, "participants": participants},
    )
    if replace_sibling_id and replace_sibling_id != meeting_id:
        archive_meeting_in_tx(conn, meeting_id=replace_sibling_id)
    return entity


def archive_meeting_in_tx(
    conn: sqlite3.Connection,
    *,
    meeting_id: str,
) -> bool:
    """Archive a meeting shadow node inside an existing SQLite transaction when its recording is deleted or collapsed into a representative sibling."""
    if not meeting_id or not _graph_tables_ready(conn):
        return False
    row = conn.execute(
        "SELECT id FROM graph_entities WHERE source_table = 'meetings' AND source_record_id = ? AND status != 'archived'",
        (meeting_id,),
    ).fetchone()
    if row is None:
        return False
    entity_id = str(row["id"])
    conn.execute(
        "UPDATE graph_entities SET status = 'archived', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        (entity_id,),
    )
    conn.execute(
        "UPDATE entity_work_state SET work_state = 'archived', updated_at = CURRENT_TIMESTAMP WHERE entity_id = ?",
        (entity_id,),
    )
    return True


def sync_conversation_in_tx(
    conn: sqlite3.Connection,
    *,
    conversation_id: str,
    title: str = "",
) -> Optional[Dict[str, Any]]:
    if not conversation_id or not _graph_tables_ready(conn):
        return None
    return upsert_entity_locked(
        conn,
        entity_type="conversation",
        display_name=(title or f"Conversation {conversation_id[:8]}").strip(),
        source_table="conversations",
        source_record_id=conversation_id,
        origin="system",
        actor="system",
    )


def sync_contact_in_tx(
    conn: sqlite3.Connection,
    *,
    contact_id: str,
    name: str,
    email: str = "",
    company: str = "",
    role: str = "",
    summary: str = "",
) -> Optional[Dict[str, Any]]:
    """Upsert an extensible contact graph entity without creating hardcoded CRM org types."""
    if not _graph_tables_ready(conn):
        return None
    sanitized_name, clean_email = sanitize_contact_identity(name, email)
    clean_name = (sanitized_name or clean_email or f"Contact {(contact_id or '')[:8]}").strip()
    if not clean_name:
        return None
    clean_company = " ".join((company or "").split()).strip()[:120]
    clean_role = " ".join((role or "").split()).strip()[:80]
    canonical_key = f"contact:default:{clean_email}" if clean_email else (f"contact:default:id:{contact_id}" if contact_id else None)
    entity = upsert_entity_locked(
        conn,
        entity_type="contact",
        display_name=clean_name,
        canonical_key=canonical_key,
        summary=summary or (" • ".join(p for p in (clean_role, clean_company, clean_email) if p)[:500]),
        origin="system",
        actor="system",
        metadata={
            "email": clean_email,
            "company": clean_company,
            "role": clean_role,
        },
    )
    if clean_name:
        _add_entity_alias_locked(conn, entity_id=entity["id"], alias=clean_name, origin="system")
    if clean_email:
        _add_entity_alias_locked(conn, entity_id=entity["id"], alias=clean_email, origin="system")
    domain = extract_non_personal_domain(clean_email)
    if domain:
        _add_entity_alias_locked(conn, entity_id=entity["id"], alias=domain, origin="system")
    return entity


def reconcile_legacy_external_records_in_tx(conn: sqlite3.Connection) -> int:
    """Re-canonicalize legacy connector-prefixed external_record nodes (e.g. 'gmail - baobab:gmail_thread:...') and consolidate duplicates onto one canonical node."""
    if not _graph_tables_ready(conn):
        return 0
    import json as _json

    rows = conn.execute(
        """
        SELECT id, canonical_key, display_name, metadata_json
        FROM graph_entities
        WHERE entity_type = 'external_record' AND status = 'active' AND COALESCE(canonical_key, '') != ''
        """
    ).fetchall()
    consolidated = 0
    for row in rows:
        eid = str(row["id"])
        old_key = str(row["canonical_key"] or "")
        meta: Dict[str, Any] = {}
        try:
            parsed = _json.loads(row["metadata_json"] or "{}")
            if isinstance(parsed, dict):
                meta = parsed
        except Exception:
            meta = {}

        src_sys = str(meta.get("source_system") or "")
        ref_kind = str(meta.get("ref_kind") or "")
        ext_id = str(meta.get("external_id") or "")
        scope = str(meta.get("source_scope") or "")

        if not ext_id and ":" in old_key:
            parts = old_key.split(":", 2)
            if len(parts) == 3:
                src_sys, ref_kind, ext_id = parts[0], parts[1], parts[2]
        if not ext_id:
            continue

        new_key = normalize_external_canonical_key(
            source_system=src_sys,
            ref_kind=ref_kind,
            external_id=ext_id,
            source_scope=scope,
        )
        if not new_key or new_key == old_key:
            continue

        existing = conn.execute(
            "SELECT id FROM graph_entities WHERE entity_type = 'external_record' AND canonical_key = ? AND id != ?",
            (new_key, eid),
        ).fetchone()
        if existing is None:
            new_display = new_key if str(row["display_name"] or "") == old_key else str(row["display_name"] or new_key)
            conn.execute(
                "UPDATE graph_entities SET canonical_key = ?, display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (new_key, new_display, eid),
            )
            consolidated += 1
            continue

        target_id = str(existing["id"])
        # Redirect edges safely onto the canonical target node and tombstone the legacy duplicate.
        edge_rows = conn.execute(
            "SELECT id, from_entity_id, to_entity_id, edge_type, role FROM graph_edges WHERE from_entity_id = ? OR to_entity_id = ?",
            (eid, eid),
        ).fetchall()
        for erow in edge_rows:
            new_from = target_id if str(erow["from_entity_id"]) == eid else str(erow["from_entity_id"])
            new_to = target_id if str(erow["to_entity_id"]) == eid else str(erow["to_entity_id"])
            if new_from == new_to:
                conn.execute("DELETE FROM graph_edges WHERE id = ?", (erow["id"],))
                continue
            dup = conn.execute(
                "SELECT id FROM graph_edges WHERE from_entity_id = ? AND to_entity_id = ? AND edge_type = ? AND role = ? AND id != ?",
                (new_from, new_to, erow["edge_type"], erow["role"], erow["id"]),
            ).fetchone()
            if dup is not None:
                conn.execute("DELETE FROM graph_edges WHERE id = ?", (erow["id"],))
            else:
                conn.execute(
                    "UPDATE graph_edges SET from_entity_id = ?, to_entity_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (new_from, new_to, erow["id"]),
                )
        conn.execute(
            "UPDATE graph_entities SET status = 'merged', merged_into_entity_id = ?, canonical_key = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (target_id, eid),
        )
        conn.execute(
            "UPDATE graph_entities SET merged_into_entity_id = ? WHERE merged_into_entity_id = ?",
            (target_id, eid),
        )
        consolidated += 1
    return consolidated


def backfill_active_work_ledger(conn: sqlite3.Connection, *, limit: int = 250) -> Dict[str, int]:
    """Bounded idempotent backfill of recent root agent tasks, open checklist items, active To-Dos, their sources/refs, indexed meetings, contacts, and conversations."""
    counts = {
        "agent_tasks": 0,
        "checklist_items": 0,
        "todos": 0,
        "todo_references": 0,
        "meetings": 0,
        "contacts": 0,
        "conversations": 0,
        "external_records_reconciled": 0,
    }
    if not _graph_tables_ready(conn):
        return counts
    counts["external_records_reconciled"] = reconcile_legacy_external_records_in_tx(conn)

    task_rows = conn.execute(
        """
        SELECT id,
               COALESCE(NULLIF(title, ''), NULLIF(original_prompt, ''), id) AS label,
               COALESCE(NULLIF(latest_status, ''), status, 'in_progress') AS eff_status,
               COALESCE(result_preview, '') AS preview
        FROM agent_tasks
        WHERE (root_task_id IS NULL OR root_task_id = id)
          AND archived_at IS NULL
          AND COALESCE(session_type, '') != 'surface_steering'
        ORDER BY COALESCE(last_turn_timestamp, updated_at, timestamp) DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    for row in task_rows:
        sync_agent_task_in_tx(
            conn,
            root_task_id=str(row["id"]),
            title=str(row["label"])[:200],
            status=str(row["eff_status"]),
            summary=str(row["preview"] or "")[:500],
        )
        counts["agent_tasks"] += 1

    checklist_rows = conn.execute(
        """
        SELECT * FROM agent_checklist_items
        WHERE archived_at IS NULL AND status IN ('pending', 'in_progress', 'waiting_user', 'waiting_external')
        ORDER BY updated_at DESC LIMIT ?
        """,
        (limit,),
    ).fetchall()
    for row in checklist_rows:
        item = dict(row)
        refs = conn.execute("SELECT * FROM agent_checklist_refs WHERE item_id = ?", (item["id"],)).fetchall()
        item["refs"] = [dict(r) for r in refs]
        sync_checklist_item_in_tx(conn, item=item, session_id=str(item["session_id"]))
        counts["checklist_items"] += 1

    todo_rows = conn.execute(
        """
        SELECT * FROM todo_items
        WHERE status NOT IN ('completed', 'dismissed', 'canceled')
        ORDER BY updated_at DESC LIMIT ?
        """,
        (limit,),
    ).fetchall()
    for row in todo_rows:
        todo_dict = dict(row)
        ent = sync_todo_item_in_tx(conn, todo_row=todo_dict)
        if ent is not None:
            sources = conn.execute("SELECT * FROM todo_sources WHERE todo_id = ?", (todo_dict["id"],)).fetchall()
            for src in sources:
                locator: Optional[Dict[str, Any]] = None
                if "source_locator_json" in src.keys() and src["source_locator_json"]:
                    try:
                        import json as _json

                        parsed = _json.loads(src["source_locator_json"])
                        if isinstance(parsed, dict):
                            locator = parsed
                    except Exception:
                        locator = None
                sync_todo_source_in_tx(
                    conn,
                    todo_entity_id=ent["id"],
                    source_kind=str(src["source_kind"]),
                    source_id=str(src["source_id"]),
                    label=str(src["source_excerpt"] if "source_excerpt" in src.keys() and src["source_excerpt"] else "")[:120],
                    source_locator=locator,
                )
            ref_table_exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'todo_references'"
            ).fetchone()
            if ref_table_exists:
                refs = conn.execute("SELECT path FROM todo_references WHERE todo_id = ?", (todo_dict["id"],)).fetchall()
                for ref_row in refs:
                    if sync_todo_reference_in_tx(conn, todo_entity_id=ent["id"], path=str(ref_row["path"])) is not None:
                        counts["todo_references"] += 1
        counts["todos"] += 1

    fts_exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meeting_transcript_fts'"
    ).fetchone()
    if fts_exists:
        try:
            from api.routes.meetings.meeting_grouping import resolve_representative_meeting_id
        except Exception:
            resolve_representative_meeting_id = None
        meeting_rows = conn.execute(
            "SELECT meeting_id, name, purpose, participants FROM meeting_transcript_fts LIMIT ?",
            (limit,),
        ).fetchall()
        seen_rep_ids: set[str] = set()
        for row in meeting_rows:
            raw_id = str(row["meeting_id"])
            rep_id = resolve_representative_meeting_id(raw_id) if resolve_representative_meeting_id else raw_id
            if rep_id != raw_id:
                archive_meeting_in_tx(conn, meeting_id=raw_id)
            if rep_id in seen_rep_ids:
                continue
            seen_rep_ids.add(rep_id)
            sync_meeting_in_tx(
                conn,
                meeting_id=rep_id,
                name=str(row["name"] or ""),
                purpose=str(row["purpose"] or ""),
                participants=str(row["participants"] or ""),
            )
            counts["meetings"] += 1

    conversations_exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversations'"
    ).fetchone()
    if conversations_exists:
        conv_rows = conn.execute(
            """
            SELECT id, title
            FROM conversations
            ORDER BY COALESCE(updated_at, created_at) DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        for row in conv_rows:
            if (
                sync_conversation_in_tx(
                    conn,
                    conversation_id=str(row["id"]),
                    title=str(row["title"] or ""),
                )
                is not None
            ):
                counts["conversations"] += 1
    return counts
