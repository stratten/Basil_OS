"""Unified Entity Graph semantic linking integrated with Zettel narrative enrichment.

Reuses Zettel's single LLM enrichment pass (no parallel background LLM daemon) so every enriched agent task, scheduled run, meeting, and conversation turn populates conceptual entities, cross-work links, and typed attributes with tiered confidence and strict user-lock protection. Also provides immediate off-critical-path single-entry Zettel kicks for freshly finished agent turns and meetings with local-model preemption.
"""

from __future__ import annotations

import asyncio
import logging
import re
import sqlite3
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    EntityGraphPermissionError,
    normalize_alias,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.service import EntityGraphService

logger = logging.getLogger(__name__)

LINKABLE_ZETTEL_SOURCE_KINDS = frozenset({"agent_task", "meeting", "conversation", "conversation_turn", "scheduled_run"})
APP_RECORD_ENTITY_TYPES = frozenset({"agent_task", "checklist_item", "todo", "meeting", "conversation", "external_record"})
CONCEPTUAL_ENTITY_TYPES = ("topic", "concept")
_ENTITY_TYPE_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
ALLOWED_CONCEPTUAL_EDGE_TYPES = frozenset({"belongs_to", "about", "relates_to", "depends_on", "blocks"})
ALLOWED_WORK_EDGE_TYPES = frozenset({"relates_to", "depends_on", "blocks", "annotates"})
ALLOWED_SEVERITY_VALUES = frozenset({"low", "medium", "high", "critical"})
ALLOWED_PRIORITY_VALUES = frozenset({"low", "normal", "high", "urgent"})
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?$")

AUTO_APPLY_CONFIDENCE = 0.80
SUGGEST_CONFIDENCE = 0.55

MAX_CONCEPTUAL_LINKS = 6
MAX_WORK_LINKS = 4
MAX_ATTRIBUTES = 4

CLOUD_LIVE_ENRICH_TIMEOUT_SECONDS = 45.0
LOCAL_LIVE_ENRICH_TIMEOUT_SECONDS = 35.0

_GENERIC_CONCEPT_NAMES = frozenset(
    {
        "user", "assistant", "basil", "paprika", "client", "clients", "project", "projects",
        "matter", "matters", "initiative", "initiatives", "topic", "topics", "concept",
        "concepts", "person", "people", "task", "tasks", "meeting", "meetings", "work",
        "general", "misc", "miscellaneous", "other", "none", "null", "unknown", "n/a",
        "follow up", "follow-up", "summary", "notes", "update", "email", "chat",
    }
)

_PENDING_LIVE_TASKS: Set[asyncio.Task] = set()
_LOCAL_LIVE_TASKS: Set[asyncio.Task] = set()
_IN_FLIGHT_BY_KEY: Dict[str, asyncio.Task] = {}
_LIVE_ENRICH_SEMAPHORE: Optional[asyncio.Semaphore] = None


def _get_live_semaphore() -> asyncio.Semaphore:
    global _LIVE_ENRICH_SEMAPHORE
    if _LIVE_ENRICH_SEMAPHORE is None:
        _LIVE_ENRICH_SEMAPHORE = asyncio.Semaphore(2)
    return _LIVE_ENRICH_SEMAPHORE


@dataclass(frozen=True)
class GraphEntityLinkProposal:
    entity_type: str
    display_name: str
    edge_type: str
    confidence: float
    reason: str = ""
    existing_entity_id: Optional[str] = None


@dataclass(frozen=True)
class GraphWorkLinkProposal:
    target_entity_id: str
    edge_type: str
    confidence: float
    reason: str = ""


@dataclass(frozen=True)
class GraphAttributeProposal:
    attr_key: str
    value: Any
    confidence: float
    reason: str = ""


@dataclass(frozen=True)
class GraphLinkBundle:
    conceptual_links: List[GraphEntityLinkProposal] = field(default_factory=list)
    work_links: List[GraphWorkLinkProposal] = field(default_factory=list)
    attributes: List[GraphAttributeProposal] = field(default_factory=list)

    @property
    def is_empty(self) -> bool:
        return not (self.conceptual_links or self.work_links or self.attributes)


def _coerce_confidence(raw: Any) -> Optional[float]:
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if val < 0.0 or val > 1.0:
        return None
    return val


def _validate_attribute(attr_key: str, raw_value: Any) -> Tuple[bool, Any]:
    key = (attr_key or "").strip().lower()
    if key == "severity":
        val = str(raw_value or "").strip().lower()
        return (val in ALLOWED_SEVERITY_VALUES), val
    if key == "priority":
        val = str(raw_value or "").strip().lower()
        if val == "medium":
            val = "normal"
        return (val in ALLOWED_PRIORITY_VALUES), val
    if key == "effort":
        try:
            num = float(raw_value)
        except (TypeError, ValueError):
            return False, None
        if 1.0 <= num <= 10.0:
            return True, round(num, 1)
        return False, None
    if key == "due_at":
        text = str(raw_value or "").strip()
        if _ISO_DATE_RE.match(text):
            return True, text
        return False, None
    return False, None


def load_active_conceptual_types_sync(conn: sqlite3.Connection) -> Tuple[str, ...]:
    """Return active hub/conceptual entity types from entity_type_definitions (including user-defined types and contact)."""
    has_table = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entity_type_definitions'"
    ).fetchone()
    if not has_table:
        return CONCEPTUAL_ENTITY_TYPES
    rows = conn.execute(
        """
        SELECT type_key
        FROM entity_type_definitions
        WHERE status = 'active' AND is_hub = 1
        ORDER BY is_builtin ASC, type_key ASC
        """
    ).fetchall()
    types = [str(r["type_key"]) for r in rows if str(r["type_key"]) not in APP_RECORD_ENTITY_TYPES]
    return tuple(types) if types else CONCEPTUAL_ENTITY_TYPES


def parse_graph_link_bundle(
    raw_payload: Any,
    *,
    allowed_entity_types: Optional[Sequence[str]] = None,
) -> GraphLinkBundle:
    """Defensively parse optional Entity Graph link proposals out of a Zettel narrative JSON dict without ever failing narrative parsing."""
    if not isinstance(raw_payload, dict):
        return GraphLinkBundle()

    allowed_set = (
        {str(t).strip().lower() for t in allowed_entity_types if str(t or "").strip()}
        if allowed_entity_types is not None
        else None
    )

    conceptual: List[GraphEntityLinkProposal] = []
    raw_conceptual = raw_payload.get("conceptual_links")
    if isinstance(raw_conceptual, list):
        for item in raw_conceptual:
            if len(conceptual) >= MAX_CONCEPTUAL_LINKS:
                break
            if not isinstance(item, dict):
                continue
            etype = str(item.get("entity_type") or "").strip().lower()
            name = str(item.get("display_name") or "").strip()[:160]
            edge_type = str(item.get("edge_type") or "relates_to").strip().lower()
            conf = _coerce_confidence(item.get("confidence"))
            if (
                not etype
                or etype in APP_RECORD_ENTITY_TYPES
                or not _ENTITY_TYPE_KEY_RE.match(etype)
                or (allowed_set is not None and etype not in allowed_set)
                or not name
                or conf is None
            ):
                continue
            if edge_type not in ALLOWED_CONCEPTUAL_EDGE_TYPES:
                edge_type = "about" if etype in ("topic", "concept") else "belongs_to"
            existing_id = str(item.get("existing_entity_id") or "").strip() or None
            reason = str(item.get("reason") or "").strip()[:240]
            conceptual.append(
                GraphEntityLinkProposal(
                    entity_type=etype,
                    display_name=name,
                    edge_type=edge_type,
                    confidence=conf,
                    reason=reason,
                    existing_entity_id=existing_id,
                )
            )

    work_links: List[GraphWorkLinkProposal] = []
    raw_work = raw_payload.get("work_links")
    if isinstance(raw_work, list):
        for item in raw_work:
            if len(work_links) >= MAX_WORK_LINKS:
                break
            if not isinstance(item, dict):
                continue
            target_id = str(item.get("target_entity_id") or "").strip()
            edge_type = str(item.get("edge_type") or "relates_to").strip().lower()
            conf = _coerce_confidence(item.get("confidence"))
            if not target_id or edge_type not in ALLOWED_WORK_EDGE_TYPES or conf is None:
                continue
            reason = str(item.get("reason") or "").strip()[:240]
            work_links.append(
                GraphWorkLinkProposal(
                    target_entity_id=target_id,
                    edge_type=edge_type,
                    confidence=conf,
                    reason=reason,
                )
            )

    attributes: List[GraphAttributeProposal] = []
    raw_attrs = raw_payload.get("attributes")
    if isinstance(raw_attrs, list):
        for item in raw_attrs:
            if len(attributes) >= MAX_ATTRIBUTES:
                break
            if not isinstance(item, dict):
                continue
            key = str(item.get("attr_key") or "").strip().lower()
            conf = _coerce_confidence(item.get("confidence"))
            if conf is None:
                continue
            ok, coerced = _validate_attribute(key, item.get("value"))
            if not ok:
                continue
            reason = str(item.get("reason") or "").strip()[:240]
            attributes.append(
                GraphAttributeProposal(attr_key=key, value=coerced, confidence=conf, reason=reason)
            )

    return GraphLinkBundle(conceptual_links=conceptual, work_links=work_links, attributes=attributes)


def _graph_tables_ready(conn: sqlite3.Connection) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_entities'"
    ).fetchone()
    return row is not None


def resolve_zettel_graph_target(
    conn: sqlite3.Connection,
    *,
    source_kind: str,
    source_id: str,
    payload: Optional[Dict[str, Any]] = None,
) -> Optional[Tuple[str, str]]:
    """Map a Zettel entry onto its canonical Entity Graph (entity_type, source_record_id) pair."""
    payload = payload or {}
    if source_kind == "agent_task":
        root_id = str(payload.get("root_task_id") or "").strip()
        if not root_id:
            row = conn.execute(
                "SELECT COALESCE(NULLIF(root_task_id, ''), id) AS rid FROM agent_tasks WHERE id = ?",
                (source_id,),
            ).fetchone()
            root_id = str(row["rid"]) if row and row["rid"] else str(source_id)
        return ("agent_task", root_id)
    if source_kind == "scheduled_run":
        task_id = str(payload.get("agent_task_id") or "").strip()
        if not task_id:
            row = conn.execute(
                "SELECT agent_task_id FROM scheduled_agent_task_runs WHERE id = ?",
                (source_id,),
            ).fetchone()
            task_id = str(row["agent_task_id"]) if row and row["agent_task_id"] else ""
        if not task_id:
            return None
        row = conn.execute(
            "SELECT COALESCE(NULLIF(root_task_id, ''), id) AS rid FROM agent_tasks WHERE id = ?",
            (task_id,),
        ).fetchone()
        root_id = str(row["rid"]) if row and row["rid"] else task_id
        return ("agent_task", root_id)
    if source_kind == "meeting":
        try:
            from api.routes.meetings.meeting_grouping import resolve_representative_meeting_id

            rep_id = resolve_representative_meeting_id(str(source_id))
        except Exception:
            rep_id = str(source_id)
        return ("meeting", rep_id)
    if source_kind == "conversation":
        conv_id = str(payload.get("conversation_id") or source_id or "").strip()
        return ("conversation", conv_id) if conv_id else None
    if source_kind == "conversation_turn":
        conv_id = str(payload.get("conversation_id") or "").strip()
        if not conv_id and ":" in str(source_id):
            conv_id = str(source_id).split(":", 1)[0].strip()
        if not conv_id:
            return None
        return ("conversation", conv_id)
    return None


def load_graph_linking_catalog_sync(
    conn: sqlite3.Connection,
    *,
    source_kind: str,
    source_id: str,
    payload: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """Load a compact Entity Graph catalog for one linkable Zettel entry, or None when graph tables are absent or the source kind is not linkable."""
    if source_kind not in LINKABLE_ZETTEL_SOURCE_KINDS:
        return None
    if not _graph_tables_ready(conn):
        return None
    target = resolve_zettel_graph_target(conn, source_kind=source_kind, source_id=source_id, payload=payload)
    if target is None:
        return None
    target_type, target_record_id = target

    source_table_map = {
        "agent_task": "agent_tasks",
        "meeting": "meetings",
        "conversation": "conversations",
    }
    self_row = conn.execute(
        "SELECT id FROM graph_entities WHERE source_table = ? AND source_record_id = ?",
        (source_table_map.get(target_type, ""), target_record_id),
    ).fetchone()
    self_entity_id = str(self_row["id"]) if self_row else None

    active_conceptual_types = load_active_conceptual_types_sync(conn)
    c_placeholders = ",".join("?" for _ in active_conceptual_types)
    concept_rows = conn.execute(
        f"""
        SELECT id, entity_type, display_name
        FROM graph_entities
        WHERE status = 'active' AND entity_type IN ({c_placeholders})
        ORDER BY updated_at DESC
        LIMIT 50
        """,
        active_conceptual_types,
    ).fetchall()
    concept_ids = [str(r["id"]) for r in concept_rows]
    aliases_by_id: Dict[str, List[str]] = {}
    if concept_ids:
        a_ph = ",".join("?" for _ in concept_ids)
        for arow in conn.execute(
            f"SELECT entity_id, alias FROM entity_aliases WHERE entity_id IN ({a_ph}) ORDER BY created_at ASC",
            tuple(concept_ids),
        ).fetchall():
            aliases_by_id.setdefault(str(arow["entity_id"]), []).append(str(arow["alias"]))

    conceptual_catalog = [
        {
            "id": str(r["id"]),
            "entity_type": str(r["entity_type"]),
            "display_name": str(r["display_name"]),
            "aliases": [a for a in aliases_by_id.get(str(r["id"]), []) if normalize_alias(a) != normalize_alias(str(r["display_name"]))][:3],
        }
        for r in concept_rows
    ]

    work_rows = conn.execute(
        """
        SELECT w.id, w.entity_type, w.display_name, COALESCE(ws.work_state, 'open') AS work_state
        FROM graph_entities w
        LEFT JOIN entity_work_state ws ON ws.entity_id = w.id
        WHERE w.status = 'active'
          AND w.entity_type IN ('agent_task', 'todo', 'meeting')
          AND (ws.work_state IS NULL OR ws.work_state IN ('open', 'in_progress', 'waiting_user', 'waiting_external'))
        ORDER BY w.updated_at DESC
        LIMIT 30
        """
    ).fetchall()
    active_work = [
        {
            "id": str(r["id"]),
            "entity_type": str(r["entity_type"]),
            "display_name": str(r["display_name"])[:100],
            "work_state": str(r["work_state"]),
        }
        for r in work_rows
        if str(r["id"]) != self_entity_id
    ][:25]

    existing_links: List[str] = []
    if self_entity_id:
        e_rows = conn.execute(
            """
            SELECT e.edge_type, n.entity_type, n.display_name
            FROM graph_edges e
            JOIN graph_entities n ON n.id = CASE WHEN e.from_entity_id = ? THEN e.to_entity_id ELSE e.from_entity_id END
            WHERE (e.from_entity_id = ? OR e.to_entity_id = ?)
              AND e.state IN ('active', 'suggested')
              AND n.status = 'active'
            LIMIT 20
            """,
            (self_entity_id, self_entity_id, self_entity_id),
        ).fetchall()
        existing_links = [f"{r['edge_type']} {r['entity_type']}: {r['display_name']}" for r in e_rows]

    return {
        "target_entity_type": target_type,
        "target_source_record_id": target_record_id,
        "self_entity_id": self_entity_id,
        "allowed_entity_types": list(active_conceptual_types),
        "conceptual_entities": conceptual_catalog,
        "active_work": active_work,
        "existing_links": existing_links,
    }


def _existing_edge_protection(
    conn: sqlite3.Connection,
    *,
    from_entity_id: str,
    to_entity_id: str,
    edge_type: str,
    role: str,
) -> Optional[Tuple[str, str, str]]:
    row = conn.execute(
        """
        SELECT state, origin, last_actor
        FROM graph_edges
        WHERE from_entity_id = ? AND to_entity_id = ? AND edge_type = ? AND role = ?
        """,
        (from_entity_id, to_entity_id, edge_type, role),
    ).fetchone()
    if row is None:
        return None
    return (str(row["state"]), str(row["origin"]), str(row["last_actor"]))


def _linked_by_other_edge_type(
    conn: sqlite3.Connection,
    *,
    from_entity_id: str,
    to_entity_id: str,
    edge_type: str,
) -> bool:
    """Whether the pair is already joined by an edge of a different type, in any state.

    Two conceptual edges of different types between the same two entities say the same thing twice: an "about" next to a "relates_to" for one topic is noise, and it is how a re-run of the enrichment kept adding a second link under another label. An undone or dismissed edge counts too, so a link the reader removed does not come back under a different type.
    """
    row = conn.execute(
        """
        SELECT 1
        FROM graph_edges
        WHERE from_entity_id = ? AND to_entity_id = ? AND edge_type != ?
        LIMIT 1
        """,
        (from_entity_id, to_entity_id, edge_type),
    ).fetchone()
    return row is not None


def _existing_attr_protection(
    conn: sqlite3.Connection,
    *,
    entity_id: str,
    attr_key: str,
) -> Optional[Tuple[str, str, str]]:
    row = conn.execute(
        "SELECT state, origin, last_actor FROM entity_attributes WHERE entity_id = ? AND attr_key = ?",
        (entity_id, attr_key),
    ).fetchone()
    if row is None:
        return None
    return (str(row["state"]), str(row["origin"]), str(row["last_actor"]))


def _lookup_existing_conceptual_sync(
    conn: sqlite3.Connection,
    *,
    entity_type: str,
    display_name: str,
    existing_entity_id: Optional[str],
) -> Optional[Dict[str, Any]]:
    if existing_entity_id:
        row = conn.execute(
            "SELECT id, entity_type, display_name FROM graph_entities WHERE id = ? AND status = 'active' AND entity_type = ?",
            (existing_entity_id, entity_type),
        ).fetchone()
        if row is not None:
            return dict(row)
    norm = normalize_alias(display_name)
    if not norm:
        return None
    row = conn.execute(
        """
        SELECT e.id, e.entity_type, e.display_name
        FROM graph_entities e
        WHERE e.status = 'active' AND e.entity_type = ?
          AND (LOWER(TRIM(e.display_name)) = ?
               OR EXISTS (SELECT 1 FROM entity_aliases a WHERE a.entity_id = e.id AND a.alias_normalized = ?))
        LIMIT 1
        """,
        (entity_type, norm, norm),
    ).fetchone()
    return dict(row) if row is not None else None


async def apply_zettel_graph_links(
    knowledge_service: Any,
    *,
    source_kind: str,
    source_id: str,
    payload: Optional[Dict[str, Any]],
    bundle: Optional[GraphLinkBundle],
    allowed_work_ids: Iterable[str] = (),
    source_agent_task_id: Optional[str] = None,
) -> Dict[str, int]:
    """Persist validated tiered-confidence links and attributes from a Zettel enrichment pass into the Entity Graph."""
    stats = {"applied_edges": 0, "suggested_edges": 0, "applied_attrs": 0, "suggested_attrs": 0, "skipped": 0}
    if bundle is None or bundle.is_empty:
        return stats
    db_path = getattr(knowledge_service, "db_path", None)
    if not db_path:
        return stats

    def _resolve_target() -> Optional[Tuple[str, str]]:
        with get_sync_connection(db_path) as conn:
            if not _graph_tables_ready(conn):
                return None
            return resolve_zettel_graph_target(conn, source_kind=source_kind, source_id=source_id, payload=payload)

    target = await asyncio.to_thread(_resolve_target)
    if target is None:
        return stats
    target_type, target_record_id = target

    service = EntityGraphService(knowledge_service)
    source_entity = await service.resolve_record_entity(
        entity_type=target_type,
        source_record_id=target_record_id,
    )
    source_entity_id = source_entity["id"]
    task_ref = source_agent_task_id or (target_record_id if target_type == "agent_task" else None)
    allowed_work_set = {str(wid) for wid in allowed_work_ids if str(wid) and str(wid) != source_entity_id}

    def _check_edge_skip(to_id: str, edge_type: str, role: str, suggested: bool) -> bool:
        with get_sync_connection(db_path) as conn:
            prot = _existing_edge_protection(
                conn, from_entity_id=source_entity_id, to_entity_id=to_id, edge_type=edge_type, role=role
            )
        if prot is None:
            return False
        state, origin, last_actor = prot
        if last_actor == "user" or origin == "system":
            return True
        if state == "active" and suggested:
            return True
        if state == "active" and not suggested:
            return True
        return False

    def _linked_other_type(to_id: str, edge_type: str) -> bool:
        with get_sync_connection(db_path) as conn:
            return _linked_by_other_edge_type(
                conn, from_entity_id=source_entity_id, to_entity_id=to_id, edge_type=edge_type
            )

    def _check_attr_skip(attr_key: str, suggested: bool) -> bool:
        with get_sync_connection(db_path) as conn:
            prot = _existing_attr_protection(conn, entity_id=source_entity_id, attr_key=attr_key)
        if prot is None:
            return False
        state, origin, last_actor = prot
        if last_actor == "user" or origin == "system":
            return True
        if state == "active":
            return True
        return False

    def _lookup_concept(it: GraphEntityLinkProposal) -> Optional[Dict[str, Any]]:
        with get_sync_connection(db_path) as conn:
            return _lookup_existing_conceptual_sync(
                conn,
                entity_type=it.entity_type,
                display_name=it.display_name,
                existing_entity_id=it.existing_entity_id,
            )

    # 1. Conceptual entity links
    for item in bundle.conceptual_links[:MAX_CONCEPTUAL_LINKS]:
        if item.confidence < SUGGEST_CONFIDENCE:
            stats["skipped"] += 1
            continue
        suggested = item.confidence < AUTO_APPLY_CONFIDENCE
        existing = await asyncio.to_thread(_lookup_concept, item)
        if existing is not None:
            target_entity_id = existing["id"]
        else:
            norm_name = normalize_alias(item.display_name)
            if suggested or len(norm_name) < 3 or norm_name in _GENERIC_CONCEPT_NAMES:
                stats["skipped"] += 1
                continue
            created = await service.resolve_record_entity(
                entity_type=item.entity_type,
                display_name=item.display_name,
                origin="agent_auto",
                actor="agent",
            )
            target_entity_id = created["id"]

        if target_entity_id == source_entity_id:
            stats["skipped"] += 1
            continue
        role = item.entity_type if item.edge_type == "belongs_to" else ""
        if await asyncio.to_thread(_check_edge_skip, target_entity_id, item.edge_type, role, suggested):
            stats["skipped"] += 1
            continue
        if await asyncio.to_thread(_linked_other_type, target_entity_id, item.edge_type):
            stats["skipped"] += 1
            continue
        try:
            await service.link_entities(
                from_entity_id=source_entity_id,
                to_entity_id=target_entity_id,
                edge_type=item.edge_type,
                role=role,
                origin="agent_suggested" if suggested else "agent_auto",
                actor="agent",
                suggested=suggested,
                confidence=item.confidence,
                reason=item.reason or "Inferred by Zettel enrichment",
                source_agent_task_id=task_ref,
                broadcast=False,
                reindex=False,
            )
            if suggested:
                stats["suggested_edges"] += 1
            else:
                stats["applied_edges"] += 1
        except (EntityGraphPermissionError, EntityGraphError):
            stats["skipped"] += 1

    # 2. Cross-work links (strictly bounded to catalog-grounded active work IDs)
    for item in bundle.work_links[:MAX_WORK_LINKS]:
        if item.confidence < SUGGEST_CONFIDENCE or item.target_entity_id not in allowed_work_set:
            stats["skipped"] += 1
            continue
        suggested = item.confidence < AUTO_APPLY_CONFIDENCE
        try:
            if item.edge_type == "annotates" and target_type == "agent_task" and not suggested:
                await service.annotate_foreign_work(
                    from_root_task_id=target_record_id,
                    target_entity_id=item.target_entity_id,
                    note=item.reason or "Related work noted during task enrichment.",
                    source_agent_task_id=task_ref,
                    broadcast=False,
                    reindex=False,
                )
                stats["applied_edges"] += 1
            else:
                if await asyncio.to_thread(_check_edge_skip, item.target_entity_id, item.edge_type, "", suggested):
                    stats["skipped"] += 1
                    continue
                await service.link_entities(
                    from_entity_id=source_entity_id,
                    to_entity_id=item.target_entity_id,
                    edge_type=item.edge_type,
                    role="",
                    origin="agent_suggested" if suggested else "agent_auto",
                    actor="agent",
                    suggested=suggested,
                    confidence=item.confidence,
                    reason=item.reason or "Inferred by Zettel enrichment",
                    source_agent_task_id=task_ref,
                    broadcast=False,
                    reindex=False,
                )
                if suggested:
                    stats["suggested_edges"] += 1
                else:
                    stats["applied_edges"] += 1
        except (EntityGraphPermissionError, EntityGraphError):
            stats["skipped"] += 1

    # 3. Typed attributes
    for item in bundle.attributes[:MAX_ATTRIBUTES]:
        if item.confidence < SUGGEST_CONFIDENCE:
            stats["skipped"] += 1
            continue
        suggested = item.confidence < AUTO_APPLY_CONFIDENCE
        if await asyncio.to_thread(_check_attr_skip, item.attr_key, suggested):
            stats["skipped"] += 1
            continue
        try:
            await service.set_entity_attribute(
                entity_id=source_entity_id,
                attr_key=item.attr_key,
                value=item.value,
                origin="agent_suggested" if suggested else "agent_auto",
                actor="agent",
                suggested=suggested,
                confidence=item.confidence,
                reason=item.reason or "Inferred by Zettel enrichment",
                source_agent_task_id=task_ref,
                broadcast=False,
                reindex=False,
            )
            if suggested:
                stats["suggested_attrs"] += 1
            else:
                stats["applied_attrs"] += 1
        except (EntityGraphPermissionError, EntityGraphError):
            stats["skipped"] += 1

    total_written = (
        stats["applied_edges"] + stats["suggested_edges"] + stats["applied_attrs"] + stats["suggested_attrs"]
    )
    if total_written > 0:
        root_task_id = await service.reindex_task_entities(source_entity_id)
        await service.broadcast_update(
            entity_id=source_entity_id,
            root_task_id=root_task_id,
            kind="semantic_links_applied",
        )
    return stats


def cancel_pending_live_enrichments() -> int:
    """Cancel in-flight local-model live Zettel/graph enrichments so a new local user turn never queues behind them."""
    canceled = 0
    for task in list(_LOCAL_LIVE_TASKS):
        if not task.done():
            task.cancel()
            canceled += 1
    return canceled


async def _resolve_live_model(fallback_llm_model: Any = None) -> Tuple[Any, bool]:
    from api.core.models.model_types import ModelCapability
    from api.core.models.reasoning.model_runtime_profile import resolve_runtime_model_profile
    from api.dependencies import get_model_usage_service
    from api.services.zettel.narrative.narrative_processing_run_policy import (
        resolve_narrative_processing_model_id,
    )

    configured_raw = ""
    try:
        from api.core.preferences.preferences_io import load_preferences

        prefs = load_preferences()
        configured_raw = str(getattr(getattr(prefs, "zettel", None), "narrative_model", "") or "").strip()
    except Exception:
        configured_raw = ""

    model = None
    if configured_raw:
        canonical = resolve_narrative_processing_model_id(configured_raw) or configured_raw
        try:
            model = await get_model_usage_service().get_model_for_task(
                capabilities={ModelCapability.REASONING},
                explicit_model_id=canonical,
            )
        except Exception:
            model = None
    if model is None and fallback_llm_model is not None:
        model = fallback_llm_model
    if model is None:
        model = await get_model_usage_service().get_model_for_task(capabilities={ModelCapability.REASONING})
    if model is None:
        return None, False
    profile = resolve_runtime_model_profile(model)
    return model, getattr(profile, "location", None) == "local"


async def run_live_zettel_enrichment(
    *,
    source_kind: str,
    source_id: str,
    fallback_llm_model: Any = None,
    inline_context: Optional[Dict[str, Any]] = None,
    inline_title: Optional[str] = None,
    inline_payload: Optional[Dict[str, Any]] = None,
    cancel_event: Any = None,
    allow_relink_final: bool = False,
) -> Dict[str, Any]:
    """Card (if needed) and run Zettel's single LLM enrichment pass + Entity Graph linking for one freshly completed source."""
    if cancel_event is not None and hasattr(cancel_event, "is_set") and cancel_event.is_set():
        return {"status": "canceled"}

    from api.dependencies import get_sqlite_knowledge_service
    from api.services.zettel import store
    from api.services.zettel.narrative.synthesizer import synthesize
    from api.services.zettel.normalization import utc_now_iso
    from api.services.zettel.sources.base import ZettelDraft, sources_by_kind

    ks = get_sqlite_knowledge_service()
    db_path = ks.db_path
    resolved_source_id = str(source_id)
    if source_kind == "meeting":
        try:
            from api.routes.meetings.meeting_grouping import resolve_representative_meeting_id

            resolved_source_id = resolve_representative_meeting_id(resolved_source_id)
        except Exception:
            pass

    def _prepare() -> Optional[Tuple[Dict[str, Any], Dict[str, Any], Optional[Dict[str, Any]]]]:
        sources = sources_by_kind()
        source = sources.get(source_kind)
        with get_sync_connection(db_path) as conn:
            if source_kind == "agent_task":
                st_row = conn.execute(
                    "SELECT session_type FROM agent_tasks WHERE id = ?",
                    (resolved_source_id,),
                ).fetchone()
                if st_row is not None and str(st_row["session_type"] or "") == "surface_steering":
                    return None
            row = conn.execute(
                "SELECT id, source_kind, source_id, event_type, occurred_at, title, summary, outcome, source_status, payload_json, narrative_state "
                "FROM zettel_entries WHERE source_kind = ? AND source_id = ?",
                (source_kind, resolved_source_id),
            ).fetchone()
            if row is not None and row["narrative_state"] == "final" and not allow_relink_final:
                return None

            if row is None:
                draft = None
                if source_kind == "meeting" and source is not None:
                    for meeting in source._all_meetings():
                        if meeting.id == resolved_source_id:
                            draft = source._draft(meeting)
                            break
                elif source_kind == "agent_task" and source is not None:
                    trow = conn.execute(
                        f"SELECT {', '.join(source._config.columns)} FROM {source._config.table} WHERE id = ?",
                        (resolved_source_id,),
                    ).fetchone()
                    if trow is not None:
                        draft = source._draft(trow)
                if draft is None and inline_title:
                    draft = ZettelDraft(
                        source_kind=source_kind,
                        source_id=resolved_source_id,
                        event_type="agent_task_run" if source_kind == "agent_task" else source_kind,
                        occurred_at=utc_now_iso(),
                        title=inline_title,
                        payload=inline_payload or {},
                    )
                if draft is None:
                    return None
                store.insert_card(conn, draft)
                if source is not None:
                    try:
                        source.stamp(conn, draft, draft.entry_id)
                    except Exception:
                        pass
                conn.commit()
                row = conn.execute(
                    "SELECT id, source_kind, source_id, event_type, occurred_at, title, summary, outcome, source_status, payload_json, narrative_state "
                    "FROM zettel_entries WHERE source_kind = ? AND source_id = ?",
                    (source_kind, resolved_source_id),
                ).fetchone()
                if row is None:
                    return None

            payload = store._safe_payload(row["payload_json"])
            if inline_payload:
                for k, v in inline_payload.items():
                    payload.setdefault(k, v)
            entry_dict = {
                "entry_id": row["id"],
                "source_kind": row["source_kind"],
                "source_id": row["source_id"],
                "event_type": row["event_type"],
                "occurred_at": row["occurred_at"],
                "title": row["title"],
                "summary": row["summary"],
                "outcome": row["outcome"],
                "source_status": row["source_status"],
                "payload": payload,
            }
            gathered = source.gather_context(conn, [resolved_source_id]).get(resolved_source_id, {}) if source is not None else {}
            if inline_context:
                merged_ctx = dict(gathered)
                for k, v in inline_context.items():
                    if v and not merged_ctx.get(k):
                        merged_ctx[k] = v
                gathered = merged_ctx
            catalog = load_graph_linking_catalog_sync(
                conn,
                source_kind=source_kind,
                source_id=resolved_source_id,
                payload=payload,
            )
            return entry_dict, gathered, catalog

    prepared = await asyncio.to_thread(_prepare)
    if prepared is None:
        return {"status": "skipped"}
    entry_dict, context_dict, catalog = prepared

    async with _get_live_semaphore():
        if cancel_event is not None and hasattr(cancel_event, "is_set") and cancel_event.is_set():
            return {"status": "canceled"}
        model, is_local = await _resolve_live_model(fallback_llm_model)
        if model is None:
            return {"status": "model_unavailable"}
        current_task = asyncio.current_task()
        if is_local and current_task is not None:
            _LOCAL_LIVE_TASKS.add(current_task)
        timeout = LOCAL_LIVE_ENRICH_TIMEOUT_SECONDS if is_local else CLOUD_LIVE_ENRICH_TIMEOUT_SECONDS
        try:
            synthesis = await asyncio.wait_for(
                synthesize(
                    entry_dict,
                    context_dict,
                    graph_catalog=catalog,
                    llm_model=model,
                ),
                timeout=timeout,
            )
        finally:
            if current_task is not None:
                _LOCAL_LIVE_TASKS.discard(current_task)

    if cancel_event is not None and hasattr(cancel_event, "is_set") and cancel_event.is_set():
        return {"status": "canceled"}

    def _persist_narrative() -> None:
        with get_sync_connection(db_path) as conn:
            store.write_narrative(
                conn,
                entry_dict["entry_id"],
                narrative=synthesis.narrative,
                model=synthesis.model_name,
            )
            store.mark_graph_linked(conn, entry_dict["entry_id"])
            conn.commit()

    await asyncio.to_thread(_persist_narrative)
    allowed_work = [w["id"] for w in (catalog or {}).get("active_work", [])]
    link_stats = await apply_zettel_graph_links(
        ks,
        source_kind=source_kind,
        source_id=resolved_source_id,
        payload=entry_dict["payload"],
        bundle=synthesis.graph_links,
        allowed_work_ids=allowed_work,
        source_agent_task_id=resolved_source_id if source_kind == "agent_task" else None,
    )
    return {"status": "enriched", "entry_id": entry_dict["entry_id"], "links": link_stats}


def _schedule_coalesced(key: str, coro_factory) -> None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    prior = _IN_FLIGHT_BY_KEY.get(key)
    if prior is not None and not prior.done():
        prior.cancel()

    async def _runner() -> None:
        try:
            await coro_factory()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug("Live Zettel/graph enrichment failed for %s: %s", key, exc)

    task = loop.create_task(_runner(), name=f"live-zettel-graph-{key}")
    _PENDING_LIVE_TASKS.add(task)
    _IN_FLIGHT_BY_KEY[key] = task

    def _cleanup(done_task: asyncio.Task) -> None:
        _PENDING_LIVE_TASKS.discard(done_task)
        _LOCAL_LIVE_TASKS.discard(done_task)
        if _IN_FLIGHT_BY_KEY.get(key) is done_task:
            _IN_FLIGHT_BY_KEY.pop(key, None)

    task.add_done_callback(_cleanup)


def schedule_agent_turn_live_enrichment(
    *,
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
    user_prompt: str,
    synthesized_text: str,
    steps: Optional[Sequence[Dict[str, Any]]] = None,
    fallback_llm_model: Any = None,
    cancel_event: Any = None,
) -> None:
    """Kick off single-call Zettel narrative + Entity Graph linking off the critical path for a finished agent turn."""
    tid = str(agent_task_id or root_task_id or "").strip()
    if not tid:
        return
    rid = str(root_task_id or tid).strip()
    step_lines = [
        f"{s.get('tool') or s.get('operation') or 'step'}: {str(s.get('description') or s.get('result') or '')[:120]}"
        for s in (steps or [])[:12]
        if isinstance(s, dict)
    ]
    inline_ctx = {
        "user_prompt": (user_prompt or "")[:1200],
        "final_answer": (synthesized_text or "")[:2000],
        "tool_steps": step_lines,
    }
    _schedule_coalesced(
        f"agent_task:{tid}",
        lambda: run_live_zettel_enrichment(
            source_kind="agent_task",
            source_id=tid,
            fallback_llm_model=fallback_llm_model,
            inline_context=inline_ctx,
            inline_title=(user_prompt or f"Task {tid[:8]}")[:160],
            inline_payload={"task_id": tid, "root_task_id": rid},
            cancel_event=cancel_event,
        ),
    )


def schedule_meeting_live_enrichment(
    meeting_id: str,
    *,
    allow_relink_final: bool = True,
) -> None:
    """Kick off single-call Zettel narrative + Entity Graph linking off the critical path for a stopped, post-processed, or edited meeting."""
    if not meeting_id:
        return
    try:
        from api.routes.meetings.meeting_grouping import resolve_representative_meeting_id

        rep_id = resolve_representative_meeting_id(meeting_id)
    except Exception:
        rep_id = meeting_id
    _schedule_coalesced(
        f"meeting:{rep_id}",
        lambda: run_live_zettel_enrichment(
            source_kind="meeting",
            source_id=rep_id,
            allow_relink_final=allow_relink_final,
        ),
    )


def schedule_conversation_turn_live_enrichment(
    *,
    conversation_id: str,
    assistant_message_id: str,
    user_message: str = "",
    assistant_response: str = "",
    conversation_title: str = "",
    fallback_llm_model: Any = None,
) -> None:
    """Kick off single-call Zettel narrative + Entity Graph linking off the critical path for a finalized conversation turn."""
    conv_id = str(conversation_id or "").strip()
    msg_id = str(assistant_message_id or "").strip()
    if not conv_id or not msg_id:
        return
    inline_ctx = {
        "conversation_id": conv_id,
        "conversation_title": (conversation_title or "")[:160],
        "user_message": (user_message or "")[:1200],
        "assistant_response": (assistant_response or "")[:2000],
    }
    _schedule_coalesced(
        f"conversation_turn:{msg_id}",
        lambda: run_live_zettel_enrichment(
            source_kind="conversation_turn",
            source_id=msg_id,
            fallback_llm_model=fallback_llm_model,
            inline_context=inline_ctx,
            inline_title=(conversation_title or user_message or f"Conversation {conv_id[:8]}")[:160],
            inline_payload={"conversation_id": conv_id, "assistant_message_id": msg_id},
        ),
    )
