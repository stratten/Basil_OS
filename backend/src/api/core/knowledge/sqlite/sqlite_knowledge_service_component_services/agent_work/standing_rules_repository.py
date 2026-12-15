"""Durable SQLite repository for unified Task-Chain and Global Standing Rules."""

from __future__ import annotations

import hashlib
import sqlite3
import uuid
from typing import Any, Dict, List, Optional

from ..infrastructure.connection import get_sync_connection, run_in_worker_thread

RULE_SCOPES = frozenset({"chain", "global"})
RULE_ORIGINS = frozenset({"user", "agent_auto", "agent_suggested"})
RULE_STATES = frozenset({"active", "suggested", "undone", "archived"})
RULE_ACTORS = frozenset({"user", "agent"})

MAX_RULE_TITLE_CHARS = 120
MAX_RULE_BODY_CHARS = 2000
MAX_RULE_REASON_CHARS = 400
MAX_RULES_PER_CHAIN = 100
MAX_GLOBAL_RULES = 100


def _clip(value: Any, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _clean_body(value: Any) -> str:
    lines = [line.rstrip() for line in str(value or "").strip().splitlines()]
    text = "\n".join(lines).strip()
    if not text:
        raise ValueError("Rule body cannot be empty.")
    if len(text) > MAX_RULE_BODY_CHARS:
        raise ValueError(f"Rule body must be at most {MAX_RULE_BODY_CHARS} characters.")
    return text


def _normalize_scope(value: Any) -> str:
    normalized = str(value or "").strip().lower()
    if normalized not in RULE_SCOPES:
        raise ValueError(f"Invalid rule scope '{value}'. Use 'chain' or 'global'.")
    return normalized


def _normalize_origin(value: Any) -> str:
    normalized = str(value or "user").strip().lower()
    if normalized not in RULE_ORIGINS:
        raise ValueError(f"Invalid rule origin '{value}'.")
    return normalized


def _normalize_state(value: Any) -> str:
    normalized = str(value or "active").strip().lower()
    if normalized not in RULE_STATES:
        raise ValueError(f"Invalid rule state '{value}'.")
    return normalized


def _normalize_actor(value: Any) -> str:
    normalized = str(value or "user").strip().lower()
    if normalized not in RULE_ACTORS:
        raise ValueError(f"Invalid rule actor '{value}'.")
    return normalized


def _row_to_rule(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "scope": row["scope"],
        "session_id": row["session_id"],
        "title": row["title"] or "",
        "body": row["body"] or "",
        "enabled": bool(row["enabled"]),
        "origin": row["origin"],
        "state": row["state"],
        "reason": row["reason"] or "",
        "promoted_from_rule_id": row["promoted_from_rule_id"],
        "source_agent_task_id": row["source_agent_task_id"],
        "last_actor": row["last_actor"],
        "sort_order": int(row["sort_order"] or 0),
        "revision": int(row["revision"] or 1),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _load_one(conn: sqlite3.Connection, rule_id: str) -> Optional[Dict[str, Any]]:
    row = conn.execute("SELECT * FROM agent_standing_rules WHERE id = ?", (rule_id,)).fetchone()
    return _row_to_rule(row) if row else None


def _next_sort_order(conn: sqlite3.Connection, scope: str, session_id: Optional[str]) -> int:
    if scope == "global":
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM agent_standing_rules WHERE scope = 'global'"
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM agent_standing_rules WHERE scope = 'chain' AND session_id = ?",
            (session_id,),
        ).fetchone()
    return int(row["max_order"]) + 1 if row else 0


def _active_count(conn: sqlite3.Connection, scope: str, session_id: Optional[str]) -> int:
    if scope == "global":
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM agent_standing_rules WHERE scope = 'global' AND state IN ('active', 'suggested')"
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM agent_standing_rules WHERE scope = 'chain' AND session_id = ? AND state IN ('active', 'suggested')",
            (session_id,),
        ).fetchone()
    return int(row["n"]) if row else 0


class AgentStandingRulesRepository:
    """Async-safe SQLite repository for Task-Chain and Global Standing Rules."""

    def __init__(self, db_path: Any) -> None:
        self.db_path = db_path

    @run_in_worker_thread
    def create_rule(
        self,
        *,
        scope: str,
        session_id: Optional[str],
        body: str,
        title: str = "",
        enabled: bool = True,
        origin: str = "user",
        state: str = "active",
        reason: str = "",
        promoted_from_rule_id: Optional[str] = None,
        source_agent_task_id: Optional[str] = None,
        actor: str = "user",
    ) -> Dict[str, Any]:
        clean_scope = _normalize_scope(scope)
        clean_origin = _normalize_origin(origin)
        clean_state = _normalize_state(state)
        clean_actor = _normalize_actor(actor)
        clean_body = _clean_body(body)
        clean_title = _clip(title, MAX_RULE_TITLE_CHARS)
        clean_reason = _clip(reason, MAX_RULE_REASON_CHARS)
        resolved_session = None if clean_scope == "global" else str(session_id or "").strip()
        if clean_scope == "chain" and not resolved_session:
            raise ValueError("Chain rules require a session_id.")
        if clean_scope == "global" and clean_origin == "agent_auto":
            raise ValueError("Global standing rules cannot be auto-created by the agent; suggest a promotion instead.")
        limit = MAX_GLOBAL_RULES if clean_scope == "global" else MAX_RULES_PER_CHAIN

        with get_sync_connection(self.db_path) as conn:
            if _active_count(conn, clean_scope, resolved_session) >= limit:
                return {"rejected": f"Maximum of {limit} {clean_scope} standing rules reached."}
            rule_id = str(uuid.uuid4())
            sort_order = _next_sort_order(conn, clean_scope, resolved_session)
            conn.execute(
                """
                INSERT INTO agent_standing_rules (
                    id, scope, session_id, title, body, enabled, origin, state, reason,
                    promoted_from_rule_id, source_agent_task_id, last_actor, sort_order, revision
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                """,
                (
                    rule_id,
                    clean_scope,
                    resolved_session,
                    clean_title,
                    clean_body,
                    1 if enabled else 0,
                    clean_origin,
                    clean_state,
                    clean_reason,
                    promoted_from_rule_id,
                    source_agent_task_id,
                    clean_actor,
                    sort_order,
                ),
            )
            if resolved_session:
                conn.execute("UPDATE agent_work_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (resolved_session,))
            conn.commit()
            return {"created": True, "rule": _load_one(conn, rule_id)}

    @run_in_worker_thread
    def get_rule(self, rule_id: str) -> Optional[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            return _load_one(conn, rule_id)

    @run_in_worker_thread
    def list_rules(
        self,
        *,
        scope: str,
        session_id: Optional[str] = None,
        include_archived: bool = False,
        include_undone: bool = True,
    ) -> List[Dict[str, Any]]:
        clean_scope = _normalize_scope(scope)
        allowed_states = ["active", "suggested"]
        if include_undone:
            allowed_states.append("undone")
        if include_archived:
            allowed_states.append("archived")
        marks = ",".join("?" * len(allowed_states))
        with get_sync_connection(self.db_path) as conn:
            if clean_scope == "global":
                rows = conn.execute(
                    f"""
                    SELECT * FROM agent_standing_rules
                    WHERE scope = 'global' AND state IN ({marks})
                    ORDER BY sort_order ASC, created_at ASC, rowid ASC
                    """,
                    allowed_states,
                ).fetchall()
            else:
                if not session_id:
                    return []
                rows = conn.execute(
                    f"""
                    SELECT * FROM agent_standing_rules
                    WHERE scope = 'chain' AND session_id = ? AND state IN ({marks})
                    ORDER BY sort_order ASC, created_at ASC, rowid ASC
                    """,
                    [session_id, *allowed_states],
                ).fetchall()
            return [_row_to_rule(row) for row in rows]

    @run_in_worker_thread
    def list_active_for_turn(self, session_id: Optional[str]) -> Dict[str, List[Dict[str, Any]]]:
        with get_sync_connection(self.db_path) as conn:
            chain_rows: List[sqlite3.Row] = []
            if session_id:
                chain_rows = conn.execute(
                    """
                    SELECT * FROM agent_standing_rules
                    WHERE scope = 'chain' AND session_id = ? AND state = 'active' AND enabled = 1
                    ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, sort_order ASC, created_at ASC, rowid ASC
                    """,
                    (session_id,),
                ).fetchall()
            global_rows = conn.execute(
                """
                SELECT * FROM agent_standing_rules
                WHERE scope = 'global' AND state = 'active' AND enabled = 1
                ORDER BY sort_order ASC, created_at ASC, rowid ASC
                """
            ).fetchall()
            return {
                "chain": [_row_to_rule(row) for row in chain_rows],
                "global": [_row_to_rule(row) for row in global_rows],
            }

    @staticmethod
    def compute_fingerprint(active: Dict[str, List[Dict[str, Any]]]) -> str:
        """Stable digest of the active chain and global rules, used to detect mid-turn changes."""
        parts: List[str] = []
        for scope_key in ("chain", "global"):
            for rule in active.get(scope_key) or []:
                parts.append(
                    f"{scope_key}:{rule['id']}:{rule['revision']}:{int(bool(rule['enabled']))}:{rule['state']}:{rule['title']}:{rule['body']}"
                )
        raw = "\n".join(parts)
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24] if raw else ""

    @run_in_worker_thread
    def update_rule(
        self,
        *,
        rule_id: str,
        changes: Dict[str, Any],
        actor: str = "user",
        expected_revision: Optional[int] = None,
        scope: Optional[str] = None,
        session_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        clean_actor = _normalize_actor(actor)
        with get_sync_connection(self.db_path) as conn:
            current = _load_one(conn, rule_id)
            if current is None:
                return None
            if scope is not None and current["scope"] != scope:
                return None
            if session_id is not None and current["session_id"] != session_id:
                return None
            if expected_revision is not None and int(expected_revision) != current["revision"]:
                return {"conflict": True, "current": current}
            if clean_actor == "agent" and current["last_actor"] == "user":
                return {"forbidden": "User-owned or user-edited standing rules cannot be modified by the agent."}

            sets: Dict[str, Any] = {}
            if "title" in changes and changes["title"] is not None:
                val = _clip(changes["title"], MAX_RULE_TITLE_CHARS)
                if val != current["title"]:
                    sets["title"] = val
            if "body" in changes and changes["body"] is not None:
                val = _clean_body(changes["body"])
                if val != current["body"]:
                    sets["body"] = val
            if "enabled" in changes and changes["enabled"] is not None:
                val = 1 if bool(changes["enabled"]) else 0
                if bool(val) != current["enabled"]:
                    sets["enabled"] = val
            if "state" in changes and changes["state"] is not None:
                val = _normalize_state(changes["state"])
                if val != current["state"]:
                    sets["state"] = val
            if "reason" in changes and changes["reason"] is not None:
                val = _clip(changes["reason"], MAX_RULE_REASON_CHARS)
                if val != current["reason"]:
                    sets["reason"] = val
            if "sort_order" in changes and changes["sort_order"] is not None:
                val = int(changes["sort_order"])
                if val != current["sort_order"]:
                    sets["sort_order"] = val

            if not sets:
                return {"changed": False, "rule": current}

            sets["last_actor"] = clean_actor
            sets["revision"] = current["revision"] + 1
            assignments = ", ".join(f"{col} = ?" for col in sets)
            params = [*sets.values(), rule_id]
            conn.execute(
                f"UPDATE agent_standing_rules SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                params,
            )
            if current["session_id"]:
                conn.execute(
                    "UPDATE agent_work_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (current["session_id"],),
                )
            conn.commit()
            return {"changed": True, "rule": _load_one(conn, rule_id)}

    @run_in_worker_thread
    def delete_rule(
        self,
        *,
        rule_id: str,
        scope: Optional[str] = None,
        session_id: Optional[str] = None,
    ) -> bool:
        with get_sync_connection(self.db_path) as conn:
            current = _load_one(conn, rule_id)
            if current is None:
                return False
            if scope is not None and current["scope"] != scope:
                return False
            if session_id is not None and current["session_id"] != session_id:
                return False
            conn.execute("DELETE FROM agent_standing_rules WHERE id = ?", (rule_id,))
            if current["session_id"]:
                conn.execute(
                    "UPDATE agent_work_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (current["session_id"],),
                )
            conn.commit()
            return True

    @run_in_worker_thread
    def promote_chain_rule(
        self,
        *,
        rule_id: str,
        session_id: str,
        title: Optional[str] = None,
        body: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        with get_sync_connection(self.db_path) as conn:
            source = _load_one(conn, rule_id)
            if source is None or source["scope"] != "chain" or source["session_id"] != session_id:
                return None
            if _active_count(conn, "global", None) >= MAX_GLOBAL_RULES:
                return {"rejected": f"Maximum of {MAX_GLOBAL_RULES} global standing rules reached."}
            clean_title = _clip(title if title is not None else source["title"], MAX_RULE_TITLE_CHARS)
            clean_body = _clean_body(body if body is not None else source["body"])
            global_id = str(uuid.uuid4())
            sort_order = _next_sort_order(conn, "global", None)
            conn.execute(
                """
                INSERT INTO agent_standing_rules (
                    id, scope, session_id, title, body, enabled, origin, state, reason,
                    promoted_from_rule_id, source_agent_task_id, last_actor, sort_order, revision
                ) VALUES (?, 'global', NULL, ?, ?, 1, 'user', 'active', '', ?, ?, 'user', ?, 1)
                """,
                (global_id, clean_title, clean_body, source["id"], source["source_agent_task_id"], sort_order),
            )
            conn.commit()
            return {"created": True, "rule": _load_one(conn, global_id)}

    @run_in_worker_thread
    def copy_carryable_rules(
        self,
        *,
        from_session_id: str,
        to_session_id: str,
        agent_task_id: Optional[str] = None,
    ) -> int:
        with get_sync_connection(self.db_path) as conn:
            existing_bodies = {
                row["body"].strip().lower()
                for row in conn.execute(
                    "SELECT body FROM agent_standing_rules WHERE scope = 'chain' AND session_id = ? AND state = 'active'",
                    (to_session_id,),
                ).fetchall()
            }
            sources = conn.execute(
                """
                SELECT * FROM agent_standing_rules
                WHERE scope = 'chain' AND session_id = ? AND state = 'active'
                ORDER BY sort_order ASC, created_at ASC, rowid ASC
                """,
                (from_session_id,),
            ).fetchall()
            copied = 0
            sort_order = _next_sort_order(conn, "chain", to_session_id)
            for row in sources:
                if row["body"].strip().lower() in existing_bodies:
                    continue
                if _active_count(conn, "chain", to_session_id) >= MAX_RULES_PER_CHAIN:
                    break
                conn.execute(
                    """
                    INSERT INTO agent_standing_rules (
                        id, scope, session_id, title, body, enabled, origin, state, reason,
                        promoted_from_rule_id, source_agent_task_id, last_actor, sort_order, revision
                    ) VALUES (?, 'chain', ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, 1)
                    """,
                    (
                        str(uuid.uuid4()),
                        to_session_id,
                        row["title"],
                        row["body"],
                        row["enabled"],
                        row["origin"],
                        row["reason"],
                        row["promoted_from_rule_id"],
                        agent_task_id or row["source_agent_task_id"],
                        row["last_actor"],
                        sort_order,
                    ),
                )
                sort_order += 1
                copied += 1
                existing_bodies.add(row["body"].strip().lower())
            if copied:
                conn.execute("UPDATE agent_work_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (to_session_id,))
            conn.commit()
            return copied


__all__ = [
    "AgentStandingRulesRepository",
    "MAX_GLOBAL_RULES",
    "MAX_RULE_BODY_CHARS",
    "MAX_RULE_REASON_CHARS",
    "MAX_RULE_TITLE_CHARS",
    "MAX_RULES_PER_CHAIN",
    "RULE_ACTORS",
    "RULE_ORIGINS",
    "RULE_SCOPES",
    "RULE_STATES",
]
