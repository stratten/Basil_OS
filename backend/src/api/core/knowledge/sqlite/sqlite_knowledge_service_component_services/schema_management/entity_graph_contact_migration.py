"""Idempotent migration that moves legacy contact_relationships rows into extensible graph_entities (entity_type='contact') and drops the standalone table."""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from typing import Any, Dict, Optional, Tuple

CONTACT_STARTER_ATTRIBUTE_DEFINITIONS: Tuple[Tuple[Any, ...], ...] = (
    ("attr_contact_email", "contact", "email", "Email", "text", None, None, "Primary normalized email address.", 0),
    ("attr_contact_company", "contact", "company", "Company", "text", None, None, "Organization or company name.", 0),
    (
        "attr_contact_relationship_type",
        "contact",
        "relationship_type",
        "Relationship",
        "enum",
        json.dumps(["colleague", "manager", "direct_report", "client", "vendor", "friend", "family", "external", "unknown"]),
        None,
        "Relationship classification used for personalization.",
        0,
    ),
    (
        "attr_contact_formality_level",
        "contact",
        "formality_level",
        "Formality",
        "enum",
        json.dumps(["casual", "friendly", "professional", "formal"]),
        None,
        "Preferred communication formality level.",
        0,
    ),
    ("attr_contact_message_count", "contact", "message_count", "Message Count", "number", None, None, "Recorded interaction count.", 0),
    ("attr_contact_last_contact_date", "contact", "last_contact_date", "Last Contacted", "date", None, None, "Most recent recorded interaction timestamp.", 0),
    ("attr_contact_response_time", "contact", "typical_response_time_hours", "Typical Response (hrs)", "number", None, None, "Typical response latency in hours.", 0),
    ("attr_contact_common_topics", "contact", "common_topics", "Common Topics", "json", None, None, "Recurring topics discussed with this contact.", 0),
    ("attr_contact_notes", "contact", "notes", "Notes", "text", None, None, "Freeform notes about this contact.", 0),
    ("attr_contact_user_id", "contact", "user_id", "Owner User ID", "text", None, None, "Owning Basil personalization user profile ID.", 0),
)


def _normalize_alias_local(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").strip()).lower()


def _sanitize_contact_identity_local(name: str, email: str) -> Tuple[str, str]:
    try:
        from api.services.entity_graph.canonical_refs import sanitize_contact_identity

        return sanitize_contact_identity(name, email)
    except Exception:
        clean_email = (email or "").strip().lower()
        clean_name = " ".join((name or "").split()).strip()[:240]
        return clean_name, clean_email


def ensure_contact_entity_type_locked(conn: sqlite3.Connection) -> None:
    """Lazily register the extensible 'contact' entity type and its starter personalization attributes."""
    conn.execute(
        """
        INSERT OR IGNORE INTO entity_type_definitions (
            type_key, label, plural_label, description, icon_hint, is_hub, default_layout, is_builtin, status
        ) VALUES (
            'contact', 'Contact', 'Contacts',
            'Extensible person or contact entity backing personalization and graph relationships.',
            'user', 1, 'table', 0, 'active'
        )
        """
    )
    for row in CONTACT_STARTER_ATTRIBUTE_DEFINITIONS:
        conn.execute(
            """
            INSERT OR IGNORE INTO attribute_definitions (
                id, entity_type, key, label, value_type, enum_values_json, target_entity_type, description, is_builtin
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            row,
        )


def _upsert_contact_attr_locked(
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
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'system', 'system', 1.0, 'Migrated from contact_relationships')
            """,
            (str(uuid.uuid4()), entity_id, attr_key, value_type, text_val, num_val, date_val, bool_val, json_val),
        )
    else:
        conn.execute(
            """
            UPDATE entity_attributes
            SET value_type = ?, text_value = ?, num_value = ?, date_value = ?, bool_value = ?, json_value = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (value_type, text_val, num_val, date_val, bool_val, json_val, existing["id"]),
        )


def migrate_and_drop_contact_relationships_locked(conn: sqlite3.Connection) -> int:
    """Copy legacy contact_relationships rows into graph_entities (entity_type='contact') and drop contact_relationships.

    Runs inside the active SchemaManager transaction; never commits.
    """
    table_row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contact_relationships'"
    ).fetchone()
    if table_row is None:
        return 0

    rows = conn.execute("SELECT * FROM contact_relationships").fetchall()
    migrated = 0
    if rows:
        ensure_contact_entity_type_locked(conn)

    for row in rows:
        row_dict: Dict[str, Any] = dict(row)
        legacy_id = str(row_dict.get("id") or str(uuid.uuid4()))
        user_id = str(row_dict.get("user_id") or "default")
        raw_name = str(row_dict.get("contact_name") or "")
        raw_email = str(row_dict.get("contact_email") or "")
        clean_name, clean_email = _sanitize_contact_identity_local(raw_name, raw_email)
        display_name = (clean_name or clean_email or f"Contact {legacy_id[:8]}")[:240]
        clean_company = " ".join(str(row_dict.get("contact_company") or row_dict.get("company") or "").split()).strip()[:120]
        rel_type = str(row_dict.get("relationship_type") or "unknown")
        formality = str(row_dict.get("formality_level") or "professional")
        canonical_key = (
            f"contact:{user_id}:{clean_email}" if clean_email else f"contact:{user_id}:id:{legacy_id}"
        )

        # Check if a graph_entities row already mirrors this legacy contact_relationships row or canonical email.
        existing = conn.execute(
            "SELECT * FROM graph_entities WHERE source_table = 'contact_relationships' AND source_record_id = ?",
            (legacy_id,),
        ).fetchone()
        if existing is None:
            existing = conn.execute(
                "SELECT * FROM graph_entities WHERE entity_type = 'contact' AND canonical_key = ?",
                (canonical_key,),
            ).fetchone()

        summary_parts = [p for p in (rel_type if rel_type != "unknown" else "", clean_company, clean_email) if p]
        summary = " • ".join(summary_parts)[:500]
        meta = {
            "user_id": user_id,
            "email": clean_email,
            "company": clean_company,
            "relationship_type": rel_type,
            "formality_level": formality,
            "legacy_contact_id": legacy_id,
        }

        if existing is not None:
            entity_id = str(existing["id"])
            merged_meta = json.loads(existing["metadata_json"] or "{}")
            merged_meta.update(meta)
            # Clear stale source_table pointer since contact_relationships is being dropped.
            conn.execute(
                """
                UPDATE graph_entities
                SET display_name = COALESCE(NULLIF(display_name, ''), ?),
                    canonical_key = COALESCE(canonical_key, ?),
                    source_table = NULL,
                    source_record_id = NULL,
                    summary = CASE WHEN summary = '' THEN ? ELSE summary END,
                    metadata_json = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (display_name, canonical_key, summary, json.dumps(merged_meta, default=str), entity_id),
            )
        else:
            id_taken = conn.execute("SELECT 1 FROM graph_entities WHERE id = ?", (legacy_id,)).fetchone()
            entity_id = str(uuid.uuid4()) if id_taken else legacy_id
            created_at = row_dict.get("created_at") or None
            updated_at = row_dict.get("updated_at") or None
            conn.execute(
                """
                INSERT INTO graph_entities (
                    id, entity_type, display_name, canonical_key, source_table, source_record_id,
                    summary, status, origin, last_actor, metadata_json, created_at, updated_at
                ) VALUES (
                    ?, 'contact', ?, ?, NULL, NULL,
                    ?, 'active', 'system', 'system', ?,
                    COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP)
                )
                """,
                (entity_id, display_name, canonical_key, summary, json.dumps(meta, default=str), created_at, updated_at),
            )

        for alias_val in (display_name, clean_email):
            norm = _normalize_alias_local(alias_val)
            if norm:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin)
                    VALUES (?, ?, ?, ?, 'system')
                    """,
                    (str(uuid.uuid4()), entity_id, alias_val[:240], norm),
                )

        common_topics_raw = row_dict.get("common_topics")
        try:
            common_topics_val = json.loads(common_topics_raw) if isinstance(common_topics_raw, str) and common_topics_raw else []
        except Exception:
            common_topics_val = []

        _upsert_contact_attr_locked(conn, entity_id=entity_id, attr_key="user_id", value_type="text", value=user_id)
        _upsert_contact_attr_locked(conn, entity_id=entity_id, attr_key="email", value_type="text", value=clean_email)
        _upsert_contact_attr_locked(conn, entity_id=entity_id, attr_key="company", value_type="text", value=clean_company)
        _upsert_contact_attr_locked(conn, entity_id=entity_id, attr_key="relationship_type", value_type="enum", value=rel_type)
        _upsert_contact_attr_locked(conn, entity_id=entity_id, attr_key="formality_level", value_type="enum", value=formality)
        _upsert_contact_attr_locked(
            conn, entity_id=entity_id, attr_key="message_count", value_type="number", value=int(row_dict.get("message_count") or 0)
        )
        _upsert_contact_attr_locked(
            conn, entity_id=entity_id, attr_key="last_contact_date", value_type="date", value=row_dict.get("last_contact_date")
        )
        _upsert_contact_attr_locked(
            conn,
            entity_id=entity_id,
            attr_key="typical_response_time_hours",
            value_type="number",
            value=row_dict.get("typical_response_time_hours"),
        )
        _upsert_contact_attr_locked(
            conn, entity_id=entity_id, attr_key="common_topics", value_type="json", value=common_topics_val
        )
        _upsert_contact_attr_locked(conn, entity_id=entity_id, attr_key="notes", value_type="text", value=row_dict.get("notes"))
        migrated += 1

    # Clear any remaining orphaned source_table='contact_relationships' pointers before dropping the table.
    conn.execute(
        """
        UPDATE graph_entities
        SET source_table = NULL, source_record_id = NULL
        WHERE source_table = 'contact_relationships'
        """
    )
    conn.execute("DROP INDEX IF EXISTS idx_contacts_email")
    conn.execute("DROP INDEX IF EXISTS idx_contacts_relationship")
    conn.execute("DROP TABLE IF EXISTS contact_relationships")
    return migrated
