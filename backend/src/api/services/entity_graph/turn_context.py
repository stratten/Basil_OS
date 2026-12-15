"""Passive, bounded cross-session work-ledger awareness injected into per-turn runtime context only when real overlaps exist."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, Dict, List, Optional, Sequence

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    normalize_alias,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)

logger = logging.getLogger(__name__)

_STOPWORDS = frozenset(
    {
        "about", "after", "again", "agent", "almost", "already", "also", "always", "another",
        "around", "asked", "based", "because", "before", "being", "below", "between", "build",
        "cannot", "check", "could", "create", "current", "details", "doing", "email", "every",
        "files", "first", "follow", "found", "going", "great", "having", "hello", "helps",
        "ideas", "image", "items", "latest", "leave", "links", "local", "looks", "making",
        "maybe", "might", "needs", "notes", "nothing", "other", "people", "please", "point",
        "pretty", "quick", "really", "right", "running", "should", "since", "small", "something",
        "start", "still", "stuff", "summary", "tasks", "thank", "thanks", "their", "there",
        "these", "thing", "things", "think", "those", "three", "through", "today", "tomorrow",
        "under", "until", "update", "using", "wanted", "where", "which", "while", "within",
        "without", "working", "would", "write", "yesterday",
    }
)

_TOKEN_RE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{3,}")


def _extract_distinctive_terms(text: str, *, max_terms: int = 8) -> List[str]:
    if not text:
        return []
    seen: set[str] = set()
    terms: List[str] = []
    for match in _TOKEN_RE.findall(text.lower()):
        cleaned = match.strip("._-")
        if len(cleaned) < 4 or cleaned in _STOPWORDS or cleaned.isdigit() or cleaned in seen:
            continue
        seen.add(cleaned)
        terms.append(cleaned)
        if len(terms) >= max_terms:
            break
    return terms


def _format_overlap_line(item: Dict[str, Any]) -> str:
    label = str(item.get("display_name") or "").strip()[:90]
    etype = str(item.get("entity_type") or "work")
    wstate = str(item.get("work_state") or "open")
    waiting = ", waiting on user" if item.get("waiting_on_user") else ""
    via = str(item.get("matched_via") or "").strip()
    via_suffix = f" (shared: {via[:50]})" if via else ""
    return f"  * [{etype}, {wstate}{waiting}] {label}{via_suffix}"


def _query_shared_checklist_lines_sync(db_path: str, *, root_task_id: Optional[str]) -> List[str]:
    if not root_task_id:
        return []
    with get_sync_connection(db_path) as conn:
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_entities'"
        ).fetchone()
        if exists is None:
            return []
        self_task_ent = conn.execute(
            "SELECT id FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id = ?",
            (root_task_id,),
        ).fetchone()
        if self_task_ent is None:
            return []
        from api.services.entity_graph.coordination import fetch_shared_checklist_items_sync

        shared_items, _ = fetch_shared_checklist_items_sync(
            conn,
            task_entity_id=str(self_task_ent["id"]),
        )
        lines: List[str] = []
        for sitem in shared_items[:3]:
            note_part = f" | note: {sitem['note'][:80]}" if sitem.get("note") else ""
            dec_part = " | decision pending" if sitem.get("has_pending_decision") else ""
            lines.append(
                f"  * [shared checklist, {sitem['status']}{dec_part}] {sitem['title'][:80]} (owned by: {sitem['owner_task_title'][:50]}){note_part}"
            )
        return lines


def _query_passive_overlaps_sync(
    db_path: str,
    *,
    root_task_id: Optional[str],
    user_prompt: str,
    reference_paths: Sequence[str],
    limit: int = 3,
) -> List[Dict[str, Any]]:
    with get_sync_connection(db_path) as conn:
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_entities'"
        ).fetchone()
        if exists is None:
            return []

        results: List[Dict[str, Any]] = []
        seen_ids: set[str] = set()

        def _add_candidate(row: Any, matched_via: str) -> None:
            if len(results) >= limit:
                return
            eid = str(row["id"])
            if eid in seen_ids:
                return
            owner = row["owner_session_id"]
            if root_task_id and (owner == root_task_id or row["source_record_id"] == root_task_id):
                return
            seen_ids.add(eid)
            results.append(
                {
                    "id": eid,
                    "entity_type": row["entity_type"],
                    "display_name": row["display_name"],
                    "work_state": row["work_state"],
                    "waiting_on_user": bool(row["waiting_on_user"]),
                    "matched_via": matched_via,
                }
            )

        # 1. Direct graph overlaps via shared conceptual or external anchors already linked to this task chain.
        if root_task_id:
            direct_rows = conn.execute(
                """
                SELECT DISTINCT
                    w.id, w.entity_type, w.display_name, w.source_record_id,
                    ws.work_state, ws.waiting_on_user, ws.owner_session_id,
                    anchor.display_name AS anchor_name
                FROM graph_entities self_ent
                JOIN graph_edges e1
                  ON (e1.from_entity_id = self_ent.id OR e1.to_entity_id = self_ent.id)
                 AND e1.state = 'active'
                JOIN graph_entities anchor
                  ON anchor.id = CASE WHEN e1.from_entity_id = self_ent.id THEN e1.to_entity_id ELSE e1.from_entity_id END
                 AND anchor.status = 'active'
                 AND anchor.entity_type NOT IN ('agent_task', 'checklist_item', 'todo', 'conversation')
                JOIN graph_edges e2
                  ON (e2.from_entity_id = anchor.id OR e2.to_entity_id = anchor.id)
                 AND e2.state = 'active'
                JOIN graph_entities w
                  ON w.id = CASE WHEN e2.from_entity_id = anchor.id THEN e2.to_entity_id ELSE e2.from_entity_id END
                 AND w.status = 'active'
                 AND w.id != self_ent.id
                 AND w.entity_type IN ('agent_task', 'checklist_item', 'todo')
                JOIN entity_work_state ws
                  ON ws.entity_id = w.id
                 AND ws.work_state IN ('open', 'in_progress', 'waiting_user', 'waiting_external')
                WHERE self_ent.source_table = 'agent_tasks'
                  AND self_ent.source_record_id = ?
                ORDER BY ws.waiting_on_user DESC, w.updated_at DESC
                LIMIT ?
                """,
                (root_task_id, limit * 2),
            ).fetchall()
            for row in direct_rows:
                _add_candidate(row, str(row["anchor_name"] or ""))

        # 2. Attached file or folder path overlaps against external_record anchors touched by other active work.
        clean_paths = [str(p).strip() for p in reference_paths if str(p).strip()][:5]
        if clean_paths and len(results) < limit:
            from api.services.entity_graph.canonical_refs import canonicalize_local_file_path

            for path_str in clean_paths:
                norm_path = canonicalize_local_file_path(path_str) or path_str.lower()
                path_rows = conn.execute(
                    """
                    SELECT DISTINCT
                        w.id, w.entity_type, w.display_name, w.source_record_id,
                        ws.work_state, ws.waiting_on_user, ws.owner_session_id,
                        ext.display_name AS anchor_name
                    FROM graph_entities ext
                    JOIN graph_edges e
                      ON (e.from_entity_id = ext.id OR e.to_entity_id = ext.id)
                     AND e.state = 'active'
                    JOIN graph_entities w
                      ON w.id = CASE WHEN e.from_entity_id = ext.id THEN e.to_entity_id ELSE e.from_entity_id END
                     AND w.status = 'active'
                     AND w.entity_type IN ('agent_task', 'checklist_item', 'todo')
                    JOIN entity_work_state ws
                      ON ws.entity_id = w.id
                     AND ws.work_state IN ('open', 'in_progress', 'waiting_user', 'waiting_external')
                    WHERE ext.entity_type = 'external_record'
                      AND ext.status = 'active'
                      AND (LOWER(ext.canonical_key) LIKE ? OR LOWER(ext.display_name) = ?)
                    ORDER BY ws.waiting_on_user DESC, w.updated_at DESC
                    LIMIT ?
                    """,
                    (f"%{norm_path}%", norm_path, limit),
                ).fetchall()
                for row in path_rows:
                    _add_candidate(row, str(row["anchor_name"] or path_str))

        # 3. High-precision conceptual & contact entity hit from the user's prompt (display_name + entity_aliases).
        norm_prompt = normalize_alias(user_prompt or "")
        if norm_prompt and len(results) < limit:
            padded_prompt = f" {norm_prompt} "
            alias_rows = conn.execute(
                """
                SELECT e.id, e.display_name, a.alias_normalized
                FROM graph_entities e
                JOIN entity_aliases a ON a.entity_id = e.id
                WHERE e.status = 'active'
                  AND e.entity_type NOT IN ('agent_task', 'checklist_item', 'todo', 'meeting', 'conversation', 'external_record')
                  AND LENGTH(TRIM(a.alias_normalized)) >= 4
                ORDER BY e.updated_at DESC
                LIMIT 200
                """
            ).fetchall()
            matched_concept_ids: List[tuple[str, str]] = []
            seen_concept_ids: set[str] = set()
            for row in alias_rows:
                cid = str(row["id"])
                if cid in seen_concept_ids:
                    continue
                alias_norm = str(row["alias_normalized"] or "").strip()
                if not alias_norm or len(alias_norm) < 4:
                    continue
                if f" {alias_norm} " in padded_prompt or ("@" in alias_norm and alias_norm in norm_prompt):
                    seen_concept_ids.add(cid)
                    matched_concept_ids.append((cid, str(row["display_name"])))
            for cid, cname in matched_concept_ids[:4]:
                if len(results) >= limit:
                    break
                c_rows = conn.execute(
                    """
                    SELECT DISTINCT
                        w.id, w.entity_type, w.display_name, w.source_record_id,
                        ws.work_state, ws.waiting_on_user, ws.owner_session_id
                    FROM graph_edges e
                    JOIN graph_entities w
                      ON w.id = CASE WHEN e.from_entity_id = ? THEN e.to_entity_id ELSE e.from_entity_id END
                     AND w.status = 'active'
                     AND w.entity_type IN ('agent_task', 'checklist_item', 'todo')
                    JOIN entity_work_state ws
                      ON ws.entity_id = w.id
                     AND ws.work_state IN ('open', 'in_progress', 'waiting_user', 'waiting_external')
                    WHERE (e.from_entity_id = ? OR e.to_entity_id = ?)
                      AND e.state = 'active'
                    ORDER BY ws.waiting_on_user DESC, w.updated_at DESC
                    LIMIT ?
                    """,
                    (cid, cid, cid, limit),
                ).fetchall()
                for row in c_rows:
                    _add_candidate(row, cname)

        # 4. High-signal multi-term overlap against active To-Dos or other active agent tasks (requires >= 2 distinctive terms).
        terms = _extract_distinctive_terms(user_prompt or "")
        if len(terms) >= 2 and len(results) < limit:
            active_rows = conn.execute(
                """
                SELECT w.id, w.entity_type, w.display_name, w.source_record_id,
                       ws.work_state, ws.waiting_on_user, ws.owner_session_id
                FROM graph_entities w
                JOIN entity_work_state ws ON ws.entity_id = w.id
                WHERE w.status = 'active'
                  AND w.entity_type IN ('agent_task', 'todo', 'checklist_item')
                  AND ws.work_state IN ('open', 'in_progress', 'waiting_user', 'waiting_external')
                ORDER BY ws.waiting_on_user DESC, w.updated_at DESC
                LIMIT 120
                """
            ).fetchall()
            scored: List[tuple[int, Any, List[str]]] = []
            for row in active_rows:
                haystack = f"{row['display_name']}".lower()
                hits = [t for t in terms if t in haystack]
                if len(hits) >= 2:
                    scored.append((len(hits), row, hits[:3]))
            scored.sort(key=lambda entry: (-entry[0], -int(bool(entry[1]["waiting_on_user"]))))
            for _, row, hits in scored:
                _add_candidate(row, ", ".join(hits))
                if len(results) >= limit:
                    break

        return results[:limit]


async def build_work_ledger_prompt_section(
    knowledge_service: Any,
    *,
    root_task_id: Optional[str],
    user_prompt: str,
    reference_paths: Sequence[str] = (),
    limit: int = 3,
) -> str:
    """Return a compact per-turn runtime context block only when active cross-session work overlaps; returns '' otherwise."""
    db_path = getattr(knowledge_service, "db_path", None)
    if not db_path:
        return ""
    try:
        overlaps = await asyncio.to_thread(
            _query_passive_overlaps_sync,
            db_path,
            root_task_id=root_task_id,
            user_prompt=user_prompt,
            reference_paths=reference_paths,
            limit=limit,
        )
        shared_lines = await asyncio.to_thread(
            _query_shared_checklist_lines_sync,
            db_path,
            root_task_id=root_task_id,
        )
    except Exception:
        logger.debug("Passive work ledger overlap lookup failed", exc_info=True)
        return ""

    if not overlaps and not shared_lines:
        return ""

    sections: List[str] = []
    if shared_lines:
        sections.append(
            "\n- Shared checklist items linked with other Basil sessions (canonical status is live; use `work_ledger` action=\"annotate\" to share updates):\n"
            + "\n".join(shared_lines)
        )
    if overlaps:
        lines = "\n".join(_format_overlap_line(item) for item in overlaps)
        sections.append(
            "\n- Related active work in other Basil sessions (check with `work_ledger` action=\"find_related_work\" before duplicating; "
            "do not mutate foreign checklists—use `work_ledger` action=\"annotate\" or action=\"link\" to coordinate):\n"
            f"{lines}"
        )
    return "".join(sections)
