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

# "awaiting_user_input" is what a task becomes while it holds a pending command, tool, or provider approval; it waits on the user exactly like the others.
_TASK_WAITING_ON_USER_STATUSES = ("awaiting_input", "awaiting_user_input", "waiting_user", "needs_clarification")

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


def _effective_task_status(conn: sqlite3.Connection, root_task_id: str) -> str:
    """The status of a task's newest turn. A task's own row keeps the status of its first turn for good, so reading its `status` column would show a task that is running a follow-up turn as finished."""
    row = conn.execute(
        "SELECT archived_at, COALESCE(NULLIF(latest_status, ''), NULLIF(status, ''), 'in_progress') AS effective_status FROM agent_tasks WHERE id = ?",
        (root_task_id,),
    ).fetchone()
    if row is None:
        return "in_progress"
    return "archived" if row["archived_at"] else str(row["effective_status"])


_UNRESOLVED_CHECKLIST_STATUSES = ("pending", "in_progress", "waiting_user", "waiting_external")


def _unresolved_checklist_count(conn: sqlite3.Connection, root_task_id: str) -> int:
    """How many live checklist items the task chain still has open. A task's own status only says its last turn ended, while its checklist says whether the chain's outcomes have happened."""
    placeholders = ",".join("?" for _ in _UNRESOLVED_CHECKLIST_STATUSES)
    try:
        row = conn.execute(
            f"""
            SELECT COUNT(*) AS n
            FROM agent_checklist_items i
            JOIN agent_work_sessions s ON s.id = i.session_id
            WHERE (s.root_task_id = ? OR s.id = ?)
              AND i.archived_at IS NULL
              AND i.status IN ({placeholders})
            """,
            (root_task_id, root_task_id, *_UNRESOLVED_CHECKLIST_STATUSES),
        ).fetchone()
    except sqlite3.OperationalError:
        return 0
    return int(row["n"]) if row else 0


def sync_agent_task_in_tx(
    conn: sqlite3.Connection,
    *,
    root_task_id: str,
    title: str,
    status: Optional[str] = None,
    summary: str = "",
) -> Optional[Dict[str, Any]]:
    if not root_task_id or not _graph_tables_ready(conn):
        return None
    st_row = conn.execute(
        "SELECT session_type FROM agent_tasks WHERE id = ?",
        (root_task_id,),
    ).fetchone()
    # A To-Do source or checklist owner can outlive its task; projecting it anyway leaves a node that looks live but that no task route can open, archive, or delete.
    if st_row is None:
        return None
    if str(st_row["session_type"] or "") == "surface_steering":
        return None
    # A caller that only knows the task exists, such as a checklist item or a reference, passes no status and gets the newest turn's, instead of overwriting the task's state with a guess.
    if status is None:
        status = _effective_task_status(conn, root_task_id)
    unresolved_items = _unresolved_checklist_count(conn, root_task_id)
    entity = upsert_entity_locked(
        conn,
        entity_type="agent_task",
        display_name=(title or f"Task {root_task_id[:8]}").strip(),
        source_table="agent_tasks",
        source_record_id=root_task_id,
        summary=summary,
        origin="system",
        actor="system",
        metadata={"root_task_id": root_task_id, "task_status": status, "unresolved_checklist_items": unresolved_items},
    )
    waiting_on_user = status in _TASK_WAITING_ON_USER_STATUSES
    work_state = (
        "archived"
        if status == "archived"
        else (
            "done"
            if status in ("completed", "done")
            else ("canceled" if status in ("canceled", "failed") else ("waiting_user" if waiting_on_user else "in_progress"))
        )
    )
    # A finished last turn does not finish the chain while its checklist still has live items, so the task stays open (not running) until they are resolved. An archived task stays archived because the user chose that.
    if unresolved_items and work_state in ("done", "canceled"):
        work_state = "open"
    upsert_work_state_locked(
        conn,
        entity_id=entity["id"],
        work_state=work_state,
        waiting_on_user=waiting_on_user,
        owner_session_id=root_task_id,
    )
    return entity


def _decoded_proposal_and_decision(item: Dict[str, Any]) -> Dict[str, Any]:
    """The item with its proposal and decision decoded. A raw table row carries them only as JSON text, and reading it as decoded would report every decision as missing."""
    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import parse_json_object

    if "proposal" in item:
        return item
    return {
        "proposal": parse_json_object(item.get("proposal_json")),
        "decision": parse_json_object(item.get("decision_json")),
    }


def _checklist_decision_state(item: Dict[str, Any]) -> Optional[str]:
    """pending, staged or submitted for a checklist item with a proposal, or None. Accepts a decoded item or a raw table row."""
    try:
        from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import proposal_state

        return proposal_state(_decoded_proposal_and_decision(item))
    except Exception:
        return None


def _checklist_decision_in_flight(item: Dict[str, Any]) -> bool:
    """True while a submitted decision has not been acted on by the agent. A decision the agent has already acted on is history, so the item no longer shows as sent and waiting."""
    try:
        from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import decision_awaits_agent

        return decision_awaits_agent(_decoded_proposal_and_decision(item))
    except Exception:
        return False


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
    decision_state = _checklist_decision_state(item)
    decision_submitted = decision_state == "submitted" and _checklist_decision_in_flight(item)
    decision_staged = decision_state == "staged"
    work_state = "archived" if archived else _CHECKLIST_STATUS_TO_WORK_STATE.get(status, "open")
    # An open structured decision the user still has to send: offered and unanswered, or answered but only staged. Plain waiting_user items with no proposal, or whose decision the agent already acted on, are not decisions.
    decision_pending = bool(work_state == "waiting_user" and decision_state in ("pending", "staged"))
    # Keep waiting_on_user=True until the agent actually moves the item out of waiting_user, while flagging pending_agent_action so the UI shows a live "Sent · awaiting agent" indicator without prematurely hiding the item.
    pending_agent_action = bool(work_state == "waiting_user" and decision_submitted)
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
            "decision_submitted": decision_submitted,
            "decision_staged": decision_staged,
            "decision_pending": decision_pending,
            "pending_agent_action": pending_agent_action,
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
        "SELECT id, COALESCE(NULLIF(title, ''), NULLIF(original_prompt, ''), id) AS label FROM agent_tasks WHERE id = ?",
        (owner_root_id,),
    ).fetchone()
    task_entity = sync_agent_task_in_tx(
        conn,
        root_task_id=owner_root_id,
        title=task_row["label"] if task_row else f"Task {owner_root_id[:8]}",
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
                "SELECT COALESCE(NULLIF(root_task_id, ''), id) AS root_id, COALESCE(NULLIF(title, ''), NULLIF(original_prompt, ''), id) AS label FROM agent_tasks WHERE id = ?",
                (raw_task_id,),
            ).fetchone()
            root_id = str(task_row["root_id"]) if task_row else raw_task_id
            task_label = str(task_row["label"]) if task_row else (label or f"Task {root_id[:8]}")
            target = sync_agent_task_in_tx(conn, root_task_id=root_id, title=task_label)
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


def purge_orphaned_agent_task_entities_in_tx(conn: sqlite3.Connection) -> int:
    """Delete agent_task graph entities whose task no longer exists, with their edges, aliases, attributes, and work state. A chain that lost its root row but still has turns is kept. Returns how many were removed."""
    if not _graph_tables_ready(conn):
        return 0
    orphan_ids = [
        str(row[0])
        for row in conn.execute(
            """
            SELECT g.id FROM graph_entities g
            WHERE g.source_table = 'agent_tasks'
              AND g.source_record_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM agent_tasks a WHERE a.id = g.source_record_id)
              AND NOT EXISTS (SELECT 1 FROM agent_tasks a WHERE a.root_task_id = g.source_record_id)
            """
        ).fetchall()
    ]
    for entity_id in orphan_ids:
        conn.execute("DELETE FROM graph_edges WHERE from_entity_id = ? OR to_entity_id = ?", (entity_id, entity_id))
        conn.execute("DELETE FROM entity_aliases WHERE entity_id = ?", (entity_id,))
        conn.execute("DELETE FROM entity_attributes WHERE entity_id = ?", (entity_id,))
        conn.execute("DELETE FROM entity_work_state WHERE entity_id = ?", (entity_id,))
        conn.execute("DELETE FROM graph_entities WHERE id = ?", (entity_id,))
    if orphan_ids:
        logger.info("Removed %d graph node(s) for agent tasks that no longer exist", len(orphan_ids))
    return len(orphan_ids)


def delete_graph_entity_rows_in_tx(conn: sqlite3.Connection, entity_id: str) -> int:
    """Delete one graph entity with its edges, aliases, attributes, and work state. Returns how many edges were removed."""
    edges_removed = conn.execute(
        "DELETE FROM graph_edges WHERE from_entity_id = ? OR to_entity_id = ?", (entity_id, entity_id)
    ).rowcount
    conn.execute("DELETE FROM entity_aliases WHERE entity_id = ?", (entity_id,))
    conn.execute("DELETE FROM entity_attributes WHERE entity_id = ?", (entity_id,))
    conn.execute("DELETE FROM entity_work_state WHERE entity_id = ?", (entity_id,))
    conn.execute("DELETE FROM graph_entities WHERE id = ?", (entity_id,))
    return int(edges_removed or 0)


def remove_record_graph_entity_in_tx(conn: sqlite3.Connection, *, source_table: str, source_record_id: str) -> Optional[Dict[str, Any]]:
    """Delete the graph entity that mirrors a record that is being deleted, so no one-sided node is left behind. Returns the removed entity id and its link count, or None when the record had no node."""
    if not source_table or not source_record_id or not _graph_tables_ready(conn):
        return None
    row = conn.execute(
        "SELECT id FROM graph_entities WHERE source_table = ? AND source_record_id = ?",
        (source_table, source_record_id),
    ).fetchone()
    if row is None:
        return None
    entity_id = str(row[0])
    return {"entity_id": entity_id, "links_removed": delete_graph_entity_rows_in_tx(conn, entity_id)}


def refresh_checklist_owner_task_in_tx(conn: sqlite3.Connection, *, session_id: str) -> Optional[Dict[str, Any]]:
    """Recompute the owning task's graph state after a checklist item was deleted, because an open item keeps its task open."""
    if not session_id or not _graph_tables_ready(conn):
        return None
    ws_row = conn.execute("SELECT root_task_id FROM agent_work_sessions WHERE id = ?", (session_id,)).fetchone()
    owner_root_id = str(ws_row["root_task_id"]) if ws_row and ws_row["root_task_id"] else session_id
    task_row = conn.execute(
        "SELECT id, COALESCE(NULLIF(title, ''), NULLIF(original_prompt, ''), id) AS label FROM agent_tasks WHERE id = ?",
        (owner_root_id,),
    ).fetchone()
    return sync_agent_task_in_tx(
        conn,
        root_task_id=owner_root_id,
        title=task_row["label"] if task_row else f"Task {owner_root_id[:8]}",
    )


def backfill_active_work_ledger(conn: sqlite3.Connection, *, limit: int = 250) -> Dict[str, int]:
    """Idempotent backfill of recent root agent tasks, open checklist items, active To-Dos, their sources/refs, indexed meetings, contacts, and conversations, plus every open task and checklist item still missing from the graph."""
    counts = {
        "agent_tasks": 0,
        "checklist_items": 0,
        "todos": 0,
        "todo_references": 0,
        "meetings": 0,
        "contacts": 0,
        "conversations": 0,
        "external_records_reconciled": 0,
        "orphaned_agent_tasks_removed": 0,
    }
    if not _graph_tables_ready(conn):
        return counts
    counts["external_records_reconciled"] = reconcile_legacy_external_records_in_tx(conn)
    counts["orphaned_agent_tasks_removed"] = purge_orphaned_agent_task_entities_in_tx(conn)

    # The limit bounds the refresh of recent records; open records that never reached the graph are always filled, otherwise Pensieve counts silently omit them.
    task_rows = conn.execute(
        """
        SELECT a.id,
               COALESCE(NULLIF(a.title, ''), NULLIF(a.original_prompt, ''), a.id) AS label,
               COALESCE(NULLIF(a.latest_status, ''), a.status, 'in_progress') AS eff_status,
               COALESCE(a.result_preview, '') AS preview
        FROM agent_tasks a
        WHERE (a.root_task_id IS NULL OR a.root_task_id = a.id)
          AND a.archived_at IS NULL
          AND COALESCE(a.session_type, '') != 'surface_steering'
          AND (
              a.id IN (
                  SELECT r.id FROM agent_tasks r
                  WHERE (r.root_task_id IS NULL OR r.root_task_id = r.id)
                    AND r.archived_at IS NULL
                    AND COALESCE(r.session_type, '') != 'surface_steering'
                  ORDER BY COALESCE(r.last_turn_timestamp, r.updated_at, r.timestamp) DESC
                  LIMIT ?
              )
              OR (
                  COALESCE(NULLIF(a.latest_status, ''), a.status, 'in_progress')
                      NOT IN ('completed', 'done', 'failed', 'canceled', 'archived')
                  AND NOT EXISTS (
                      SELECT 1 FROM graph_entities g
                      JOIN entity_work_state gws ON gws.entity_id = g.id
                      WHERE g.source_table = 'agent_tasks' AND g.source_record_id = a.id
                        AND COALESCE(gws.waiting_on_user, 0) = CASE
                            WHEN COALESCE(NULLIF(a.latest_status, ''), a.status, 'in_progress') IN ('awaiting_input', 'awaiting_user_input', 'waiting_user', 'needs_clarification')
                            THEN 1 ELSE 0 END
                  )
              )
          )
        ORDER BY COALESCE(a.last_turn_timestamp, a.updated_at, a.timestamp) DESC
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
        SELECT i.* FROM agent_checklist_items i
        WHERE i.archived_at IS NULL
          AND i.status IN ('pending', 'in_progress', 'waiting_user', 'waiting_external')
          AND (
              i.id IN (
                  SELECT r.id FROM agent_checklist_items r
                  WHERE r.archived_at IS NULL
                    AND r.status IN ('pending', 'in_progress', 'waiting_user', 'waiting_external')
                  ORDER BY r.updated_at DESC
                  LIMIT ?
              )
              OR NOT EXISTS (
                  SELECT 1 FROM graph_entities g
                  WHERE g.source_table = 'agent_checklist_items' AND g.source_record_id = i.id
                    AND CASE WHEN json_valid(g.metadata_json) THEN json_extract(g.metadata_json, '$.decision_pending') END IS NOT NULL
              )
          )
        ORDER BY i.updated_at DESC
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
