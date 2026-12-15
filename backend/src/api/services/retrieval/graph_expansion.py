"""1-2 hop Global Entity Graph expansion for UnifiedRetrievalService.search."""

from __future__ import annotations

import re
import sqlite3
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    normalize_alias,
)

_TOKEN_RE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._@-]{2,}")
_STOPWORDS = frozenset(
    {
        "about", "after", "again", "all", "and", "any", "are", "been", "before", "between",
        "but", "can", "did", "does", "for", "from", "had", "has", "have", "her", "him",
        "his", "how", "into", "its", "last", "more", "most", "not", "now", "our", "out",
        "over", "she", "some", "than", "that", "the", "their", "them", "then", "there",
        "these", "they", "this", "those", "through", "today", "under", "was", "week",
        "were", "what", "when", "where", "which", "who", "why", "will", "with", "would",
        "you", "your",
    }
)


@dataclass(frozen=True)
class GraphExpansionResult:
    ranked_document_ids: List[str]
    provenance_by_doc: Dict[str, List[str]]
    graph_matches: List[Dict[str, Any]]


def _extract_query_terms(query: str) -> Tuple[str, List[str]]:
    norm_full = normalize_alias(query)
    terms: List[str] = []
    seen: set[str] = set()
    for token in _TOKEN_RE.findall(norm_full):
        cleaned = token.strip("._-")
        if len(cleaned) < 3 or cleaned in _STOPWORDS or cleaned.isdigit() or cleaned in seen:
            continue
        seen.add(cleaned)
        terms.append(cleaned)
        if len(terms) >= 8:
            break
    return norm_full, terms


def expand_query_via_entity_graph(
    conn: sqlite3.Connection,
    *,
    query: str,
    source_kinds: Sequence[str],
    limit: int = 20,
) -> GraphExpansionResult:
    """Match query terms/aliases to active graph entities and expand 1-2 hops to retrieval document IDs."""
    exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_entities'"
    ).fetchone()
    if exists is None:
        return GraphExpansionResult([], {}, [])

    norm_full, terms = _extract_query_terms(query)
    if not norm_full and not terms:
        return GraphExpansionResult([], {}, [])

    allowed_kinds = set(source_kinds)

    # 1. Seed matching entities from graph_entities.display_name and entity_aliases.alias_normalized.
    seed_scores: Dict[str, Tuple[float, str, str]] = {}
    padded_query = f" {norm_full} "

    candidates = conn.execute(
        """
        SELECT e.id, e.entity_type, e.display_name, a.alias_normalized
        FROM graph_entities e
        JOIN entity_aliases a ON a.entity_id = e.id
        WHERE e.status = 'active'
          AND LENGTH(TRIM(a.alias_normalized)) >= 3
        ORDER BY e.updated_at DESC
        LIMIT 400
        """
    ).fetchall()

    for row in candidates:
        eid = str(row["id"])
        alias_norm = str(row["alias_normalized"] or "").strip()
        if not alias_norm or len(alias_norm) < 3:
            continue
        score = 0.0
        if alias_norm == norm_full:
            score = 3.0
        elif len(alias_norm) >= 4 and f" {alias_norm} " in padded_query:
            score = 2.5
        elif "@" in alias_norm and alias_norm in norm_full:
            score = 2.5
        else:
            hits = sum(1 for t in terms if len(t) >= 4 and t in alias_norm)
            if hits >= 2 or (hits == 1 and len(terms) == 1 and len(alias_norm) <= len(terms[0]) + 10):
                score = 1.0 + 0.4 * hits
        if score > 0:
            prev = seed_scores.get(eid)
            if prev is None or score > prev[0]:
                seed_scores[eid] = (score, str(row["entity_type"]), str(row["display_name"]))

    if not seed_scores:
        return GraphExpansionResult([], {}, [])

    top_seeds = sorted(seed_scores.items(), key=lambda item: (-item[1][0], item[0]))[:10]
    seed_ids = [eid for eid, _ in top_seeds]
    seed_label_by_id = {eid: f"{etype}: {name}" for eid, (_, etype, name) in top_seeds}

    # 2. 1-hop expansion from seed entities across active edges.
    ph = ",".join("?" for _ in seed_ids)
    hop1_rows = conn.execute(
        f"""
        SELECT e.from_entity_id, e.to_entity_id, e.edge_type,
               n.id AS neighbor_id, n.entity_type, n.display_name, n.source_record_id,
               ws.owner_session_id, ws.work_state
        FROM graph_edges e
        JOIN graph_entities n
          ON n.id = CASE WHEN e.from_entity_id IN ({ph}) THEN e.to_entity_id ELSE e.from_entity_id END
        LEFT JOIN entity_work_state ws ON ws.entity_id = n.id
        WHERE (e.from_entity_id IN ({ph}) OR e.to_entity_id IN ({ph}))
          AND e.state = 'active'
          AND n.status = 'active'
        ORDER BY n.updated_at DESC
        LIMIT 120
        """,
        (*seed_ids, *seed_ids, *seed_ids),
    ).fetchall()

    # Track hop-1 hub entities (e.g. a contact -> client, or a task -> project) for a bounded 2nd hop.
    hop2_bridge_ids: List[str] = []
    bridge_origin: Dict[str, str] = {}

    doc_scores: Dict[str, float] = {}
    provenance_by_doc: Dict[str, List[str]] = {}
    todo_matches: List[Dict[str, Any]] = []
    seen_todo_ids: set[str] = set()

    def _register_entity(
        *,
        entity_type: str,
        source_record_id: Optional[str],
        owner_session_id: Optional[str],
        display_name: str,
        work_state: Optional[str],
        weight: float,
        via_label: str,
    ) -> None:
        if entity_type == "agent_task" and source_record_id and "agent_task" in allowed_kinds:
            doc_id = f"agent_task:{source_record_id}"
            doc_scores[doc_id] = max(doc_scores.get(doc_id, 0.0), weight)
            prov = provenance_by_doc.setdefault(doc_id, [])
            if via_label not in prov:
                prov.append(via_label)
        elif entity_type == "checklist_item" and owner_session_id and "agent_task" in allowed_kinds:
            doc_id = f"agent_task:{owner_session_id}"
            doc_scores[doc_id] = max(doc_scores.get(doc_id, 0.0), weight * 0.9)
            prov = provenance_by_doc.setdefault(doc_id, [])
            if via_label not in prov:
                prov.append(via_label)
        elif entity_type == "meeting" and source_record_id and "meeting" in allowed_kinds:
            doc_id = f"meeting:{source_record_id}"
            doc_scores[doc_id] = max(doc_scores.get(doc_id, 0.0), weight)
            prov = provenance_by_doc.setdefault(doc_id, [])
            if via_label not in prov:
                prov.append(via_label)
        elif entity_type == "conversation" and source_record_id and "conversation" in allowed_kinds:
            z_rows = conn.execute(
                """
                SELECT source_id FROM zettel_entries
                WHERE source_kind = 'conversation_turn'
                  AND payload_json LIKE ?
                ORDER BY occurred_at DESC
                LIMIT 3
                """,
                (f'%"conversation_id": "{source_record_id}"%',),
            ).fetchall()
            for zrow in z_rows:
                doc_id = f"conversation:{zrow['source_id']}"
                doc_scores[doc_id] = max(doc_scores.get(doc_id, 0.0), weight * 0.85)
                prov = provenance_by_doc.setdefault(doc_id, [])
                if via_label not in prov:
                    prov.append(via_label)
        elif entity_type == "todo" and source_record_id and source_record_id not in seen_todo_ids:
            seen_todo_ids.add(source_record_id)
            todo_matches.append(
                {
                    "entity_type": "todo",
                    "source_record_id": source_record_id,
                    "display_name": display_name,
                    "work_state": work_state or "open",
                    "via": via_label,
                }
            )

    for row in hop1_rows:
        from_id = str(row["from_entity_id"])
        to_id = str(row["to_entity_id"])
        seed_id = from_id if from_id in seed_label_by_id else to_id
        via_label = seed_label_by_id.get(seed_id, "")
        base_weight = seed_scores.get(seed_id, (1.0, "", ""))[0]
        nid = str(row["neighbor_id"])
        ntype = str(row["entity_type"])

        _register_entity(
            entity_type=ntype,
            source_record_id=row["source_record_id"],
            owner_session_id=row["owner_session_id"],
            display_name=str(row["display_name"] or ""),
            work_state=row["work_state"],
            weight=base_weight,
            via_label=via_label,
        )
        if (
            ntype not in ("agent_task", "checklist_item", "todo", "conversation")
            and nid not in seed_label_by_id
            and len(hop2_bridge_ids) < 8
        ):
            hop2_bridge_ids.append(nid)
            bridge_origin[nid] = f"{via_label} -> {ntype}: {row['display_name']}"

    # 3. Bounded 2-hop expansion via conceptual/contact/external bridge nodes.
    if hop2_bridge_ids:
        bph = ",".join("?" for _ in hop2_bridge_ids)
        hop2_rows = conn.execute(
            f"""
            SELECT e.from_entity_id, e.to_entity_id,
                   n.entity_type, n.display_name, n.source_record_id,
                   ws.owner_session_id, ws.work_state
            FROM graph_edges e
            JOIN graph_entities n
              ON n.id = CASE WHEN e.from_entity_id IN ({bph}) THEN e.to_entity_id ELSE e.from_entity_id END
            LEFT JOIN entity_work_state ws ON ws.entity_id = n.id
            WHERE (e.from_entity_id IN ({bph}) OR e.to_entity_id IN ({bph}))
              AND e.state = 'active'
              AND n.status = 'active'
              AND n.entity_type IN ('agent_task', 'checklist_item', 'meeting', 'conversation', 'todo')
            ORDER BY n.updated_at DESC
            LIMIT 60
            """,
            (*hop2_bridge_ids, *hop2_bridge_ids, *hop2_bridge_ids),
        ).fetchall()
        for row in hop2_rows:
            from_id = str(row["from_entity_id"])
            to_id = str(row["to_entity_id"])
            bridge_id = from_id if from_id in bridge_origin else to_id
            via_label = bridge_origin.get(bridge_id, "")
            _register_entity(
                entity_type=str(row["entity_type"]),
                source_record_id=row["source_record_id"],
                owner_session_id=row["owner_session_id"],
                display_name=str(row["display_name"] or ""),
                work_state=row["work_state"],
                weight=0.75,
                via_label=via_label,
            )

    ranked_docs = [
        doc_id
        for doc_id, _ in sorted(doc_scores.items(), key=lambda item: (-item[1], item[0]))
    ][:limit]

    graph_matches: List[Dict[str, Any]] = [
        {
            "entity_id": eid,
            "entity_type": etype,
            "display_name": name,
            "match_score": round(score, 2),
        }
        for eid, (score, etype, name) in top_seeds[:6]
    ]
    for tmatch in todo_matches[:6]:
        graph_matches.append(tmatch)

    return GraphExpansionResult(
        ranked_document_ids=ranked_docs,
        provenance_by_doc=provenance_by_doc,
        graph_matches=graph_matches,
    )
