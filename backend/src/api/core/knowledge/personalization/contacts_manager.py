"""Contact management facade backed by extensible graph_entities (entity_type='contact')."""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import uuid
from datetime import datetime
from typing import Any, Dict, Optional

from api.core.utc_time import utc_now_naive_iso_z
from ..personalization_models import (
    ContactRelationship,
    FormalityLevel,
    RelationshipType,
)
from ..sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    normalize_alias,
    upsert_entity_locked,
)
from ..sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from ..sqlite.sqlite_knowledge_service_component_services.schema_management.entity_graph_contact_migration import (
    ensure_contact_entity_type_locked,
)
from .contact_context import normalize_email_address

logger = logging.getLogger(__name__)


def _parse_iso_dt(value: Any, fallback: Optional[datetime] = None) -> Optional[datetime]:
    if not value:
        return fallback
    if isinstance(value, datetime):
        return value
    raw = str(value).strip()
    if not raw:
        return fallback
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).replace(tzinfo=None)
    except Exception:
        return fallback


def _safe_enum(enum_cls: Any, value: Any, default: Any) -> Any:
    if value is None:
        return default
    try:
        return enum_cls(str(value).strip().lower())
    except Exception:
        return default


def _upsert_attr_locked(
    conn: sqlite3.Connection,
    *,
    entity_id: str,
    attr_key: str,
    value_type: str,
    value: Any,
) -> None:
    if value is None:
        return
    text_val = num_val = date_val = bool_val = json_val = None
    if value_type in ("text", "enum"):
        text_val = str(value).strip()
        if not text_val:
            return
    elif value_type == "number":
        num_val = float(value)
    elif value_type == "date":
        date_val = str(value).strip()
        if not date_val:
            return
    elif value_type == "boolean":
        bool_val = 1 if bool(value) else 0
    else:
        json_val = value if isinstance(value, str) else json.dumps(value, default=str)

    existing = conn.execute(
        "SELECT id FROM entity_attributes WHERE entity_id = ? AND attr_key = ?",
        (entity_id, attr_key),
    ).fetchone()
    if existing is None:
        conn.execute(
            """
            INSERT INTO entity_attributes (
                id, entity_id, attr_key, value_type, text_value, num_value, date_value, bool_value, json_value,
                state, origin, last_actor, confidence, reason
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'system', 'system', 1.0, '')
            """,
            (str(uuid.uuid4()), entity_id, attr_key, value_type, text_val, num_val, date_val, bool_val, json_val),
        )
    else:
        conn.execute(
            """
            UPDATE entity_attributes
            SET value_type = ?, text_value = ?, num_value = ?, date_value = ?, bool_value = ?, json_value = ?,
                state = 'active', updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (value_type, text_val, num_val, date_val, bool_val, json_val, existing["id"]),
        )


def _read_contact_attrs_locked(conn: sqlite3.Connection, entity_id: str) -> Dict[str, Any]:
    rows = conn.execute(
        "SELECT * FROM entity_attributes WHERE entity_id = ? AND state = 'active'",
        (entity_id,),
    ).fetchall()
    out: Dict[str, Any] = {}
    for row in rows:
        vtype = row["value_type"]
        if vtype in ("text", "enum", "entity_ref"):
            out[row["attr_key"]] = row["text_value"]
        elif vtype == "number":
            out[row["attr_key"]] = row["num_value"]
        elif vtype == "date":
            out[row["attr_key"]] = row["date_value"]
        elif vtype == "boolean":
            out[row["attr_key"]] = bool(row["bool_value"]) if row["bool_value"] is not None else None
        else:
            out[row["attr_key"]] = json.loads(row["json_value"]) if row["json_value"] else []
    return out


def _entity_to_contact_model(
    conn: sqlite3.Connection,
    entity_row: sqlite3.Row,
    *,
    default_user_id: str = "default",
) -> ContactRelationship:
    meta = json.loads(entity_row["metadata_json"] or "{}")
    attrs = _read_contact_attrs_locked(conn, str(entity_row["id"]))
    email = str(attrs.get("email") or meta.get("email") or "").strip().lower()
    raw_name = str(entity_row["display_name"] or "").strip()
    contact_name = raw_name if raw_name and raw_name.lower() != email else (meta.get("contact_name") or None)
    company = attrs.get("company") or meta.get("company") or None
    user_id = str(attrs.get("user_id") or meta.get("user_id") or default_user_id)
    rel_type = _safe_enum(RelationshipType, attrs.get("relationship_type") or meta.get("relationship_type"), RelationshipType.UNKNOWN)
    formality = _safe_enum(FormalityLevel, attrs.get("formality_level") or meta.get("formality_level"), FormalityLevel.PROFESSIONAL)
    msg_count = int(attrs.get("message_count") or 0)
    last_contact_dt = _parse_iso_dt(attrs.get("last_contact_date"))
    resp_hours = attrs.get("typical_response_time_hours")
    common_topics = attrs.get("common_topics")
    if not isinstance(common_topics, list):
        common_topics = []
    notes = attrs.get("notes")
    now_dt = datetime.utcnow()
    created_dt = _parse_iso_dt(entity_row["created_at"], now_dt) or now_dt
    updated_dt = _parse_iso_dt(entity_row["updated_at"], created_dt) or created_dt
    return ContactRelationship(
        id=str(entity_row["id"]),
        user_id=user_id,
        contact_name=contact_name,
        contact_email=email,
        contact_company=str(company) if company else None,
        relationship_type=rel_type,
        formality_level=formality,
        message_count=msg_count,
        last_contact_date=last_contact_dt,
        typical_response_time_hours=float(resp_hours) if resp_hours is not None else None,
        common_topics=common_topics,
        notes=str(notes) if notes is not None else None,
        created_at=created_dt,
        updated_at=updated_dt,
    )


def _find_contact_row_locked(
    conn: sqlite3.Connection,
    *,
    user_id: str,
    normalized_email: str,
) -> Optional[sqlite3.Row]:
    canonical_key = f"contact:{user_id}:{normalized_email}"
    row = conn.execute(
        """
        SELECT * FROM graph_entities
        WHERE entity_type = 'contact' AND status = 'active' AND canonical_key = ?
        LIMIT 1
        """,
        (canonical_key,),
    ).fetchone()
    if row is not None:
        return row
    # Fallback by email alias + user_id attribute (handles user-created contacts via Graph Lens).
    candidates = conn.execute(
        """
        SELECT e.*
        FROM graph_entities e
        JOIN entity_aliases al ON al.entity_id = e.id
        WHERE e.entity_type = 'contact' AND e.status = 'active' AND al.alias_normalized = ?
        ORDER BY e.updated_at DESC
        """,
        (normalized_email,),
    ).fetchall()
    for cand in candidates:
        meta = json.loads(cand["metadata_json"] or "{}")
        cand_uid = str(meta.get("user_id") or "default")
        if cand_uid == user_id:
            return cand
    return None


class ContactsManager:
    """Manages contact relationships backed directly by extensible graph_entities (entity_type='contact')."""

    def __init__(self, db_path: str):
        self.db_path = db_path

    async def get_or_create_contact(
        self,
        contact_email: str,
        contact_name: Optional[str] = None,
        user_id: str = "default",
        contact_company: Optional[str] = None,
    ) -> ContactRelationship:
        """Get an existing contact graph entity or create one lazily."""
        normalized_email = normalize_email_address(contact_email)
        if not normalized_email:
            raise ValueError(f"Invalid contact email: {contact_email}")

        def _run() -> ContactRelationship:
            with get_sync_connection(self.db_path, ensure_schema=False) as conn:
                existing = _find_contact_row_locked(conn, user_id=user_id, normalized_email=normalized_email)
                if existing is not None:
                    return _entity_to_contact_model(conn, existing, default_user_id=user_id)

                ensure_contact_entity_type_locked(conn)
                clean_name = " ".join((contact_name or "").split()).strip()[:240]
                clean_company = " ".join((contact_company or "").split()).strip()[:120]
                display_name = clean_name or normalized_email
                canonical_key = f"contact:{user_id}:{normalized_email}"
                summary = " • ".join(p for p in (clean_company, normalized_email) if p)[:500]
                entity = upsert_entity_locked(
                    conn,
                    entity_type="contact",
                    display_name=display_name,
                    canonical_key=canonical_key,
                    summary=summary,
                    origin="system",
                    actor="system",
                    metadata={
                        "user_id": user_id,
                        "email": normalized_email,
                        "contact_name": clean_name or None,
                        "company": clean_company or None,
                        "relationship_type": RelationshipType.UNKNOWN.value,
                        "formality_level": FormalityLevel.PROFESSIONAL.value,
                    },
                )
                entity_id = str(entity["id"])
                from api.services.entity_graph.canonical_refs import extract_non_personal_domain

                domain_alias = extract_non_personal_domain(normalized_email)
                for alias_val in (display_name, normalized_email, domain_alias):
                    if not alias_val:
                        continue
                    norm = normalize_alias(alias_val)
                    if norm:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
                            VALUES (?, ?, ?, ?, 'system')
                            """,
                            (str(uuid.uuid4()), entity_id, alias_val[:240], norm),
                        )

                _upsert_attr_locked(conn, entity_id=entity_id, attr_key="user_id", value_type="text", value=user_id)
                _upsert_attr_locked(conn, entity_id=entity_id, attr_key="email", value_type="text", value=normalized_email)
                if clean_company:
                    _upsert_attr_locked(conn, entity_id=entity_id, attr_key="company", value_type="text", value=clean_company)
                _upsert_attr_locked(
                    conn,
                    entity_id=entity_id,
                    attr_key="relationship_type",
                    value_type="enum",
                    value=RelationshipType.UNKNOWN.value,
                )
                _upsert_attr_locked(
                    conn,
                    entity_id=entity_id,
                    attr_key="formality_level",
                    value_type="enum",
                    value=FormalityLevel.PROFESSIONAL.value,
                )
                _upsert_attr_locked(conn, entity_id=entity_id, attr_key="message_count", value_type="number", value=0)
                _upsert_attr_locked(conn, entity_id=entity_id, attr_key="common_topics", value_type="json", value=[])
                conn.commit()
                logger.info(f"Created new contact graph entity for {normalized_email}")
                row = conn.execute("SELECT * FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()
                return _entity_to_contact_model(conn, row, default_user_id=user_id)

        return await asyncio.to_thread(_run)

    async def get_contact_by_email(
        self,
        contact_email: str,
        user_id: str = "default",
    ) -> Optional[ContactRelationship]:
        """Get an existing contact graph entity without creating a new record."""
        normalized_email = normalize_email_address(contact_email)
        if not normalized_email:
            return None

        def _run() -> Optional[ContactRelationship]:
            with get_sync_connection(self.db_path, ensure_schema=False) as conn:
                row = _find_contact_row_locked(conn, user_id=user_id, normalized_email=normalized_email)
                if row is None:
                    return None
                return _entity_to_contact_model(conn, row, default_user_id=user_id)

        return await asyncio.to_thread(_run)

    async def update_contact_interaction(
        self,
        contact_email: str,
        user_id: str = "default",
    ) -> None:
        """Increment interaction count and stamp last_contact_date on the contact graph entity."""
        normalized_email = normalize_email_address(contact_email)
        if not normalized_email:
            raise ValueError(f"Invalid contact email: {contact_email}")

        def _run() -> None:
            with get_sync_connection(self.db_path, ensure_schema=False) as conn:
                row = _find_contact_row_locked(conn, user_id=user_id, normalized_email=normalized_email)
                if row is None:
                    return
                entity_id = str(row["id"])
                attrs = _read_contact_attrs_locked(conn, entity_id)
                next_count = int(attrs.get("message_count") or 0) + 1
                now = utc_now_naive_iso_z()
                _upsert_attr_locked(conn, entity_id=entity_id, attr_key="message_count", value_type="number", value=next_count)
                _upsert_attr_locked(conn, entity_id=entity_id, attr_key="last_contact_date", value_type="date", value=now)
                conn.execute(
                    "UPDATE graph_entities SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (entity_id,),
                )
                conn.commit()

        await asyncio.to_thread(_run)

    async def delete_contacts_for_user(self, user_id: str = "default") -> int:
        """Delete personalization-owned contact graph entities for a user profile reset."""

        def _run() -> int:
            with get_sync_connection(self.db_path, ensure_schema=False) as conn:
                rows = conn.execute(
                    """
                    SELECT DISTINCT e.id
                    FROM graph_entities e
                    LEFT JOIN entity_attributes a ON a.entity_id = e.id AND a.attr_key = 'user_id'
                    WHERE e.entity_type = 'contact'
                      AND (a.text_value = ? OR e.canonical_key LIKE ?)
                    """,
                    (user_id, f"contact:{user_id}:%"),
                ).fetchall()
                ids = [str(r["id"]) for r in rows]
                if not ids:
                    return 0
                ph = ",".join("?" for _ in ids)
                conn.execute(f"DELETE FROM graph_entities WHERE id IN ({ph})", tuple(ids))
                conn.commit()
                return len(ids)

        return await asyncio.to_thread(_run)
