"""Scoped Entity-Link Sweep: fast SQL/FTS5 candidate discovery across local Basil history followed by bounded model-judged confidence scoring."""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import uuid
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    EntityGraphError,
    normalize_alias,
    upsert_edge_locked,
    upsert_entity_locked,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.core.models.model_types import ModelCapability

logger = logging.getLogger(__name__)

AUTO_APPLY_CONFIDENCE = 0.80
SUGGEST_CONFIDENCE = 0.55
MAX_SWEEP_CANDIDATES = 150
SCORING_BATCH_SIZE = 25
ALLOWED_SWEEP_EDGE_TYPES = frozenset({"belongs_to", "about", "relates_to", "depends_on", "blocks"})


@dataclass(frozen=True)
class SweepCandidate:
    candidate_id: str
    entity_type: str
    source_table: str
    source_record_id: str
    title: str
    excerpt: str
    matched_term: str
    existing_entity_id: Optional[str] = None


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?",
        (name,),
    ).fetchone()
    return row is not None


def _fts_phrase(term: str) -> Optional[str]:
    clean = " ".join((term or "").strip().split())
    if len(clean) < 2:
        return None
    escaped = clean.replace('"', '""')
    return f'"{escaped}"'


def _snippet_around(text: str, term: str, max_len: int = 240) -> str:
    clean = " ".join((text or "").split())
    if not clean:
        return ""
    if len(clean) <= max_len:
        return clean
    idx = clean.lower().find((term or "").lower())
    if idx < 0:
        return clean[:max_len] + "…"
    start = max(0, idx - max_len // 3)
    end = min(len(clean), start + max_len)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(clean) else ""
    return f"{prefix}{clean[start:end]}{suffix}"


def _collect_candidates_sync(
    db_path: str,
    *,
    entity_id: str,
    extra_terms: Optional[Sequence[str]] = None,
    include_turn_content: bool = True,
    max_candidates: int = 120,
    register_extra_terms_as_aliases: bool = True,
) -> Tuple[Dict[str, Any], List[str], List[SweepCandidate]]:
    """Collect candidate local Basil records matching the target entity's name, aliases, and optional search terms."""
    cap = max(1, min(int(max_candidates or 120), MAX_SWEEP_CANDIDATES))
    with get_sync_connection(db_path) as conn:
        ent_row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
        if ent_row is None:
            raise EntityGraphError(f"Entity not found: {entity_id}")
        target_entity = dict(ent_row)

        alias_rows = conn.execute(
            "SELECT alias FROM entity_aliases WHERE entity_id = ?",
            (entity_id,),
        ).fetchall()

        seen_norm: set[str] = set()
        terms: List[str] = []

        def _add_term(raw: Optional[str]) -> None:
            clean = " ".join((raw or "").strip().split())
            norm = normalize_alias(clean)
            if len(norm) >= 2 and norm not in seen_norm:
                seen_norm.add(norm)
                terms.append(clean)

        _add_term(target_entity.get("display_name"))
        for r in alias_rows:
            _add_term(r["alias"])
        for t in extra_terms or []:
            clean_t = " ".join((str(t) or "").strip().split())
            norm_t = normalize_alias(clean_t)
            if len(norm_t) >= 2:
                _add_term(clean_t)
                if register_extra_terms_as_aliases:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
                        VALUES (?, ?, ?, ?, 'agent_auto')
                        """,
                        (str(uuid.uuid4()), entity_id, clean_t[:240], norm_t),
                    )
        if register_extra_terms_as_aliases and extra_terms:
            conn.commit()

        if not terms:
            return target_entity, [], []

        # Skip any entity already linked (active, suggested, or user-undone/dismissed) to target_entity.
        linked_rows = conn.execute(
            """
            SELECT from_entity_id, to_entity_id
            FROM graph_edges
            WHERE (from_entity_id = ? OR to_entity_id = ?)
              AND (state IN ('active', 'suggested') OR last_actor = 'user')
            """,
            (entity_id, entity_id),
        ).fetchall()
        excluded_entity_ids: set[str] = {entity_id}
        for r in linked_rows:
            excluded_entity_ids.add(str(r["from_entity_id"]))
            excluded_entity_ids.add(str(r["to_entity_id"]))

        existing_shadow_map: Dict[Tuple[str, str], str] = {}
        for r in conn.execute(
            "SELECT id, source_table, source_record_id FROM graph_entities WHERE source_table IS NOT NULL AND source_record_id IS NOT NULL AND status = 'active'"
        ).fetchall():
            existing_shadow_map[(str(r["source_table"]), str(r["source_record_id"]))] = str(r["id"])

        candidates: List[SweepCandidate] = []
        seen_records: set[Tuple[str, str]] = set()

        def _push(
            *,
            entity_type: str,
            source_table: str,
            source_record_id: str,
            title: str,
            excerpt: str,
            matched_term: str,
        ) -> bool:
            if len(candidates) >= cap:
                return False
            rec_key = (source_table, str(source_record_id))
            if rec_key in seen_records:
                return True
            existing_eid = existing_shadow_map.get(rec_key)
            if existing_eid and existing_eid in excluded_entity_ids:
                return True
            seen_records.add(rec_key)
            candidates.append(
                SweepCandidate(
                    candidate_id=f"{entity_type}:{source_record_id}",
                    entity_type=entity_type,
                    source_table=source_table,
                    source_record_id=str(source_record_id),
                    title=(title or source_record_id).strip()[:180],
                    excerpt=_snippet_around(excerpt or title, matched_term),
                    matched_term=matched_term,
                    existing_entity_id=existing_eid,
                )
            )
            return len(candidates) < cap

        per_source_limit = max(25, cap)
        has_task_fts = _table_exists(conn, "agent_task_search_fts")
        has_meeting_fts = _table_exists(conn, "meeting_transcript_fts")
        has_meetings = _table_exists(conn, "meetings")
        has_checklists = _table_exists(conn, "agent_checklist_items")
        has_todos = _table_exists(conn, "todo_items")
        has_conversations = _table_exists(conn, "conversations")
        has_conv_messages = _table_exists(conn, "conversation_messages")

        for term in terms:
            if len(candidates) >= cap:
                break
            like = f"%{term.lower()}%"
            fts_q = _fts_phrase(term)

            # 1. Agent tasks (FTS includes turn-level content; LIKE covers titles/prompts/summaries cleanly).
            if include_turn_content and has_task_fts and fts_q:
                try:
                    rows = conn.execute(
                        """
                        SELECT f.root_task_id, f.content,
                               COALESCE(t.title, t.original_prompt, f.root_task_id) AS title
                        FROM agent_task_search_fts f
                        LEFT JOIN agent_tasks t ON t.id = f.root_task_id
                        WHERE agent_task_search_fts MATCH ?
                          AND COALESCE(t.session_type, 'chain') != 'surface_steering'
                        LIMIT ?
                        """,
                        (fts_q, per_source_limit),
                    ).fetchall()
                    for r in rows:
                        if not _push(
                            entity_type="agent_task",
                            source_table="agent_tasks",
                            source_record_id=str(r["root_task_id"]),
                            title=str(r["title"] or r["root_task_id"]),
                            excerpt=str(r["content"] or r["title"] or ""),
                            matched_term=term,
                        ):
                            break
                except sqlite3.OperationalError:
                    logger.debug("FTS query failed on agent_task_search_fts for %r; falling back to LIKE", term)

            if len(candidates) < cap:
                rows = conn.execute(
                    """
                    SELECT COALESCE(root_task_id, id) AS rid,
                           COALESCE(title, original_prompt, id) AS title,
                           COALESCE(result_preview, original_prompt, transcribed_prompt, title, '') AS body
                    FROM agent_tasks
                    WHERE COALESCE(session_type, 'chain') != 'surface_steering'
                      AND (
                        LOWER(COALESCE(title, '')) LIKE ?
                        OR LOWER(COALESCE(original_prompt, '')) LIKE ?
                        OR LOWER(COALESCE(transcribed_prompt, '')) LIKE ?
                        OR LOWER(COALESCE(result_preview, '')) LIKE ?
                      )
                    ORDER BY timestamp DESC
                    LIMIT ?
                    """,
                    (like, like, like, like, per_source_limit),
                ).fetchall()
                for r in rows:
                    if not _push(
                        entity_type="agent_task",
                        source_table="agent_tasks",
                        source_record_id=str(r["rid"]),
                        title=str(r["title"] or r["rid"]),
                        excerpt=str(r["body"] or r["title"] or ""),
                        matched_term=term,
                    ):
                        break

            # 2. Checklist items
            if len(candidates) < cap and has_checklists:
                rows = conn.execute(
                    """
                    SELECT id, title, COALESCE(detail, note, title, '') AS body
                    FROM agent_checklist_items
                    WHERE archived_at IS NULL
                      AND (
                        LOWER(COALESCE(title, '')) LIKE ?
                        OR LOWER(COALESCE(detail, '')) LIKE ?
                        OR LOWER(COALESCE(note, '')) LIKE ?
                      )
                    ORDER BY updated_at DESC
                    LIMIT ?
                    """,
                    (like, like, like, per_source_limit),
                ).fetchall()
                for r in rows:
                    if not _push(
                        entity_type="checklist_item",
                        source_table="agent_checklist_items",
                        source_record_id=str(r["id"]),
                        title=str(r["title"] or r["id"]),
                        excerpt=str(r["body"] or ""),
                        matched_term=term,
                    ):
                        break

            # 3. To-dos
            if len(candidates) < cap and has_todos:
                rows = conn.execute(
                    """
                    SELECT id, title, COALESCE(description, notes, title, '') AS body
                    FROM todo_items
                    WHERE LOWER(COALESCE(title, '')) LIKE ?
                       OR LOWER(COALESCE(description, '')) LIKE ?
                       OR LOWER(COALESCE(notes, '')) LIKE ?
                    ORDER BY updated_at DESC
                    LIMIT ?
                    """,
                    (like, like, like, per_source_limit),
                ).fetchall()
                for r in rows:
                    if not _push(
                        entity_type="todo",
                        source_table="todo_items",
                        source_record_id=str(r["id"]),
                        title=str(r["title"] or r["id"]),
                        excerpt=str(r["body"] or ""),
                        matched_term=term,
                    ):
                        break

            # 4. Meetings & transcripts
            if len(candidates) < cap and has_meeting_fts and fts_q:
                try:
                    rows = conn.execute(
                        """
                        SELECT meeting_id, name, COALESCE(purpose, '') || ' ' || COALESCE(transcript, '') AS body
                        FROM meeting_transcript_fts
                        WHERE meeting_transcript_fts MATCH ?
                        LIMIT ?
                        """,
                        (fts_q, per_source_limit),
                    ).fetchall()
                    for r in rows:
                        if not _push(
                            entity_type="meeting",
                            source_table="meetings",
                            source_record_id=str(r["meeting_id"]),
                            title=str(r["name"] or r["meeting_id"]),
                            excerpt=str(r["body"] or r["name"] or ""),
                            matched_term=term,
                        ):
                            break
                except sqlite3.OperationalError:
                    logger.debug("FTS query failed on meeting_transcript_fts for %r", term)

            if len(candidates) < cap and has_meetings:
                cols = {r["name"] for r in conn.execute("PRAGMA table_info(meetings)").fetchall()}
                title_col = "name" if "name" in cols else ("title" if "title" in cols else "id")
                desc_col = "purpose" if "purpose" in cols else title_col
                rows = conn.execute(
                    f"""
                    SELECT id, COALESCE({title_col}, id) AS title, COALESCE({desc_col}, '') AS body
                    FROM meetings
                    WHERE LOWER(COALESCE({title_col}, '')) LIKE ? OR LOWER(COALESCE({desc_col}, '')) LIKE ?
                    LIMIT ?
                    """,
                    (like, like, per_source_limit),
                ).fetchall()
                for r in rows:
                    if not _push(
                        entity_type="meeting",
                        source_table="meetings",
                        source_record_id=str(r["id"]),
                        title=str(r["title"] or r["id"]),
                        excerpt=str(r["body"] or ""),
                        matched_term=term,
                    ):
                        break

            # 5. Conversations & turn-level messages
            if len(candidates) < cap and has_conversations:
                rows = conn.execute(
                    """
                    SELECT id, COALESCE(title, id) AS title
                    FROM conversations
                    WHERE LOWER(COALESCE(title, '')) LIKE ?
                    ORDER BY updated_at DESC
                    LIMIT ?
                    """,
                    (like, per_source_limit),
                ).fetchall()
                for r in rows:
                    if not _push(
                        entity_type="conversation",
                        source_table="conversations",
                        source_record_id=str(r["id"]),
                        title=str(r["title"] or r["id"]),
                        excerpt=str(r["title"] or ""),
                        matched_term=term,
                    ):
                        break

            if len(candidates) < cap and include_turn_content and has_conversations and has_conv_messages:
                rows = conn.execute(
                    """
                    SELECT c.id, COALESCE(c.title, c.id) AS title, m.content AS body
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    WHERE LOWER(COALESCE(m.content, '')) LIKE ?
                    ORDER BY m.timestamp DESC
                    LIMIT ?
                    """,
                    (like, per_source_limit),
                ).fetchall()
                for r in rows:
                    if not _push(
                        entity_type="conversation",
                        source_table="conversations",
                        source_record_id=str(r["id"]),
                        title=str(r["title"] or r["id"]),
                        excerpt=str(r["body"] or r["title"] or ""),
                        matched_term=term,
                    ):
                        break

        return target_entity, terms, candidates


async def _score_candidate_batch(
    model: Any,
    *,
    target_entity: Dict[str, Any],
    terms: Sequence[str],
    batch: Sequence[SweepCandidate],
    default_edge_type: str,
) -> Dict[str, Tuple[float, str, str]]:
    """Ask the reasoning model to score each candidate's genuine relevance (0.0..1.0) to target_entity."""
    from api.services.agent_processing.lifecycle.execution_graph.agent_json_decision import (
        parse_json_object_response,
    )
    from api.services.agent_processing.lifecycle.execution_graph.agent_model_caller import (
        call_agent_model_with_messages,
    )

    candidate_payload = [
        {
            "candidate_id": c.candidate_id,
            "type": c.entity_type,
            "title": c.title,
            "excerpt": c.excerpt,
        }
        for c in batch
    ]
    system_message = (
        "You evaluate whether candidate local Basil work records (agent tasks, checklist items, to-dos, meetings, conversations) genuinely belong to or relate to a target graph entity.\n"
        "Judge semantic relevance carefully from each candidate's title and excerpt—do not auto-approve incidental, unrelated, or false-positive substring matches.\n"
        "Score confidence on 0.0 to 1.0:\n"
        "- 0.80 to 1.00: Clear, direct connection to the target entity (will auto-link).\n"
        "- 0.55 to 0.79: Plausible or indirect connection needing user review (will be suggested).\n"
        "- Below 0.55: Unrelated or too weak (will be skipped).\n"
        f"Choose edge_type from: belongs_to, about, relates_to, depends_on, blocks (default: {default_edge_type}).\n"
        "Respond with ONLY a JSON object in this exact shape:\n"
        '{"decisions": [{"candidate_id": "...", "confidence": 0.92, "edge_type": "belongs_to", "reason": "<short reason>"}]}'
    )
    user_message = (
        f"TARGET ENTITY:\n"
        f"- display_name: {target_entity.get('display_name')}\n"
        f"- entity_type: {target_entity.get('entity_type')}\n"
        f"- summary: {(target_entity.get('summary') or '')[:300]}\n"
        f"- known_terms: {json.dumps(list(terms), ensure_ascii=False)}\n\n"
        f"CANDIDATES:\n{json.dumps(candidate_payload, ensure_ascii=False)}"
    )

    response_text = await call_agent_model_with_messages(
        model,
        [
            {"role": "system", "content": system_message},
            {"role": "user", "content": user_message},
        ],
        enable_web_search=False,
        max_tokens=1600,
    )
    parsed = parse_json_object_response(response_text)
    decisions_raw = parsed.get("decisions") if isinstance(parsed, dict) else None
    scores: Dict[str, Tuple[float, str, str]] = {}
    if not isinstance(decisions_raw, list):
        return scores

    for item in decisions_raw:
        if not isinstance(item, dict):
            continue
        cid = str(item.get("candidate_id") or "").strip()
        if not cid:
            continue
        try:
            conf = float(item.get("confidence"))
        except (TypeError, ValueError):
            continue
        conf = max(0.0, min(1.0, conf))
        et = str(item.get("edge_type") or default_edge_type).strip().lower()
        if et not in ALLOWED_SWEEP_EDGE_TYPES:
            et = default_edge_type
        reason = str(item.get("reason") or "").strip()[:240]
        scores[cid] = (conf, et, reason)
    return scores


def _apply_sweep_links_sync(
    db_path: str,
    *,
    target_entity_id: str,
    candidates: Sequence[SweepCandidate],
    scores: Dict[str, Tuple[float, str, str]],
    default_edge_type: str,
    fallback_suggest_only: bool,
    source_agent_task_id: Optional[str],
) -> Dict[str, Any]:
    """Persist scored sweep edges in a single atomic SQLite transaction, respecting user-locked edges."""
    auto_linked: List[Dict[str, Any]] = []
    suggested: List[Dict[str, Any]] = []
    skipped = 0

    with get_sync_connection(db_path) as conn:
        for cand in candidates:
            scored = scores.get(cand.candidate_id)
            if scored is not None:
                confidence, edge_type, reason = scored
            elif fallback_suggest_only:
                confidence = 0.65
                edge_type = default_edge_type
                reason = f"Matched '{cand.matched_term}' (awaiting review)"
            else:
                skipped += 1
                continue

            if confidence < SUGGEST_CONFIDENCE:
                skipped += 1
                continue

            is_auto = (not fallback_suggest_only) and confidence >= AUTO_APPLY_CONFIDENCE
            state = "active" if is_auto else "suggested"
            origin = "agent_auto" if is_auto else "agent_suggested"

            shadow_id = cand.existing_entity_id
            if not shadow_id:
                shadow = upsert_entity_locked(
                    conn,
                    entity_type=cand.entity_type,
                    display_name=cand.title,
                    source_table=cand.source_table,
                    source_record_id=cand.source_record_id,
                    summary=cand.excerpt,
                    origin="system",
                    actor="system",
                )
                shadow_id = shadow["id"]

            try:
                edge = upsert_edge_locked(
                    conn,
                    from_entity_id=shadow_id,
                    to_entity_id=target_entity_id,
                    edge_type=edge_type,
                    state=state,
                    origin=origin,
                    actor="agent",
                    confidence=round(confidence, 3),
                    reason=reason or f"Scoped sweep match for '{cand.matched_term}'",
                    source_agent_task_id=source_agent_task_id,
                )
            except Exception:
                # User-locked edge or constraint conflict: skip safely without aborting the batch.
                skipped += 1
                continue

            entry = {
                "edge_id": edge["id"],
                "from_entity_id": shadow_id,
                "entity_type": cand.entity_type,
                "title": cand.title,
                "edge_type": edge_type,
                "confidence": round(confidence, 3),
                "reason": edge.get("reason", ""),
            }
            if is_auto:
                auto_linked.append(entry)
            else:
                suggested.append(entry)

        conn.commit()

    return {
        "auto_linked_count": len(auto_linked),
        "suggested_count": len(suggested),
        "skipped_count": skipped,
        "auto_linked": auto_linked[:25],
        "suggested": suggested[:25],
    }


async def run_scoped_entity_sweep(
    db_path: str,
    *,
    entity_id: str,
    terms: Optional[Sequence[str]] = None,
    edge_type: str = "belongs_to",
    include_turn_content: bool = True,
    max_candidates: int = 120,
    score_with_model: bool = True,
    llm_model: Any = None,
    source_agent_task_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Discover local Basil records mentioning an entity and link them using model-judged confidence tiers."""
    clean_edge_type = (edge_type or "belongs_to").strip().lower()
    if clean_edge_type not in ALLOWED_SWEEP_EDGE_TYPES:
        clean_edge_type = "belongs_to"

    target_entity, search_terms, candidates = await asyncio.to_thread(
        _collect_candidates_sync,
        db_path,
        entity_id=entity_id,
        extra_terms=terms,
        include_turn_content=include_turn_content,
        max_candidates=max_candidates,
    )

    if not candidates:
        return {
            "entity_id": entity_id,
            "entity_name": target_entity.get("display_name"),
            "search_terms": search_terms,
            "candidates_scanned": 0,
            "model_scored": False,
            "auto_linked_count": 0,
            "suggested_count": 0,
            "skipped_count": 0,
            "auto_linked": [],
            "suggested": [],
        }

    model = llm_model
    if score_with_model and model is None:
        try:
            from api.dependencies import get_model_usage_service

            model = await get_model_usage_service().get_model_for_task(
                capabilities={ModelCapability.REASONING},
            )
        except Exception:
            logger.info("Scoped sweep could not acquire reasoning model; queuing candidates as suggested.")
            model = None

    scores: Dict[str, Tuple[float, str, str]] = {}
    model_scored = False
    if score_with_model and model is not None:
        for i in range(0, len(candidates), SCORING_BATCH_SIZE):
            batch = candidates[i : i + SCORING_BATCH_SIZE]
            try:
                batch_scores = await _score_candidate_batch(
                    model,
                    target_entity=target_entity,
                    terms=search_terms,
                    batch=batch,
                    default_edge_type=clean_edge_type,
                )
                if batch_scores:
                    model_scored = True
                    scores.update(batch_scores)
            except Exception as exc:
                logger.warning("Scoped sweep scoring batch failed; falling back to suggested for remaining items: %s", exc)

    applied = await asyncio.to_thread(
        _apply_sweep_links_sync,
        db_path,
        target_entity_id=entity_id,
        candidates=candidates,
        scores=scores,
        default_edge_type=clean_edge_type,
        fallback_suggest_only=not model_scored,
        source_agent_task_id=source_agent_task_id,
    )
    return {
        "entity_id": entity_id,
        "entity_name": target_entity.get("display_name"),
        "search_terms": search_terms,
        "candidates_scanned": len(candidates),
        "model_scored": model_scored,
        **applied,
    }
