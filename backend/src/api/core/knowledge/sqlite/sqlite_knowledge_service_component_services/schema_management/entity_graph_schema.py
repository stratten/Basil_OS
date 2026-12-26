"""Schema definition and idempotent migration for the Global Entity Graph and Shared Work Ledger."""

from __future__ import annotations

import json
import sqlite3
from typing import Tuple

from .entity_graph_contact_migration import (
    CONTACT_STARTER_ATTRIBUTE_DEFINITIONS,
    ensure_contact_entity_type_locked,
    migrate_and_drop_contact_relationships_locked,
)

# Built-in app record primitives and neutral starter conceptual types. Domain types (e.g. account, project, vendor, deal) are defined on demand in entity_type_definitions; 'contact' is ensured lazily on first contact access.
ENTITY_TYPES: Tuple[str, ...] = (
    "agent_task",
    "checklist_item",
    "todo",
    "meeting",
    "conversation",
    "external_record",
    "topic",
    "concept",
)

BUILTIN_ENTITY_TYPE_DEFINITIONS: Tuple[Tuple[str, str, str, str, str, int, str, int], ...] = (
    ("agent_task", "Agent Task", "Agent Tasks", "Basil agent task session chain.", "sparkles", 0, "grouped_cards", 1),
    ("checklist_item", "Checklist Item", "Checklist Items", "Tracked checklist item inside an agent task.", "check-square", 0, "grouped_cards", 1),
    ("todo", "To-Do", "To-Dos", "User or assistant-tracked To-Do item.", "check-circle", 0, "grouped_cards", 1),
    ("meeting", "Meeting", "Meetings", "Recorded or transcribed meeting session.", "calendar", 0, "grouped_cards", 1),
    ("conversation", "Conversation", "Conversations", "Direct chat conversation thread in Basil.", "message-square", 0, "grouped_cards", 1),
    ("external_record", "External Link", "External Links", "Canonical pointer/projection to an external system record (Gmail, Linear, Slack, etc.).", "link", 0, "table", 1),
    ("topic", "Topic", "Topics", "Recurring subject or theme across work.", "hash", 1, "force_2d", 1),
    ("concept", "Concept", "Concepts", "Conceptual entity or idea linked across work.", "lightbulb", 1, "force_2d", 1),
)

EDGE_TYPES: Tuple[str, ...] = (
    "belongs_to",
    "about",
    "touches",
    "depends_on",
    "blocks",
    "duplicates",
    "supersedes",
    "derived_from",
    "relates_to",
    "annotates",
    "handoff_proposed",
)

ATTRIBUTE_VALUE_TYPES: Tuple[str, ...] = (
    "text",
    "number",
    "enum",
    "date",
    "boolean",
    "entity_ref",
    "json",
)

WORK_STATES: Tuple[str, ...] = (
    "open",
    "in_progress",
    "waiting_user",
    "waiting_external",
    "done",
    "canceled",
    "archived",
)

BUILTIN_ATTRIBUTE_DEFINITIONS = (
    (
        "attr_severity",
        None,
        "severity",
        "Severity",
        "enum",
        json.dumps(["low", "medium", "high", "critical"]),
        None,
        "Work item or risk severity level.",
        1,
    ),
    (
        "attr_priority",
        None,
        "priority",
        "Priority",
        "enum",
        json.dumps(["low", "normal", "high", "urgent"]),
        None,
        "Execution priority.",
        1,
    ),
    (
        "attr_effort",
        None,
        "effort",
        "Effort",
        "number",
        None,
        None,
        "Estimated effort score (1 to 10).",
        1,
    ),
    (
        "attr_due_at",
        None,
        "due_at",
        "Due Date",
        "date",
        None,
        None,
        "ISO-8601 due date or timestamp.",
        1,
    ),
)

# The keys Basil seeds on every start. Only these definitions are protected from deletion. Older databases also hold built-in rows for client, initiative, project, and matter that Basil no longer seeds, and those can be deleted like any other field.
SEEDED_ATTRIBUTE_KEYS = frozenset(row[2] for row in BUILTIN_ATTRIBUTE_DEFINITIONS)

ENTITY_GRAPH_DDL_STATEMENTS: Tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS entity_type_definitions (
        type_key TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        plural_label TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        icon_hint TEXT NOT NULL DEFAULT 'tag',
        is_hub INTEGER NOT NULL DEFAULT 1,
        default_layout TEXT NOT NULL DEFAULT 'table',
        is_builtin INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS graph_entities (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        display_name TEXT NOT NULL,
        canonical_key TEXT,
        source_table TEXT,
        source_record_id TEXT,
        summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged', 'archived')),
        merged_into_entity_id TEXT REFERENCES graph_entities(id) ON DELETE SET NULL,
        origin TEXT NOT NULL DEFAULT 'system' CHECK (origin IN ('system', 'user', 'agent_auto', 'agent_suggested')),
        last_actor TEXT NOT NULL DEFAULT 'system' CHECK (last_actor IN ('system', 'user', 'agent')),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        last_synced_at TEXT,
        open_url TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
    """
    CREATE UNIQUE INDEX IF NOT EXISTS idx_graph_entities_source
    ON graph_entities(source_table, source_record_id)
    WHERE source_table IS NOT NULL AND source_record_id IS NOT NULL
    """,
    """
    CREATE UNIQUE INDEX IF NOT EXISTS idx_graph_entities_canonical_key
    ON graph_entities(entity_type, canonical_key)
    WHERE canonical_key IS NOT NULL
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_graph_entities_type_status
    ON graph_entities(entity_type, status, updated_at DESC)
    """,
    """
    CREATE TABLE IF NOT EXISTS entity_aliases (
        id TEXT PRIMARY KEY,
        entity_id TEXT NOT NULL REFERENCES graph_entities(id) ON DELETE CASCADE,
        alias TEXT NOT NULL,
        alias_normalized TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT 'system' CHECK (origin IN ('system', 'user', 'agent_auto', 'agent_suggested')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(entity_id, alias_normalized)
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_entity_aliases_normalized
    ON entity_aliases(alias_normalized)
    """,
    """
    CREATE TABLE IF NOT EXISTS graph_edges (
        id TEXT PRIMARY KEY,
        from_entity_id TEXT NOT NULL REFERENCES graph_entities(id) ON DELETE CASCADE,
        to_entity_id TEXT NOT NULL REFERENCES graph_entities(id) ON DELETE CASCADE,
        edge_type TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'suggested', 'undone', 'dismissed')),
        origin TEXT NOT NULL DEFAULT 'system' CHECK (origin IN ('system', 'user', 'agent_auto', 'agent_suggested')),
        last_actor TEXT NOT NULL DEFAULT 'system' CHECK (last_actor IN ('system', 'user', 'agent')),
        confidence REAL NOT NULL DEFAULT 1.0,
        reason TEXT NOT NULL DEFAULT '',
        source_agent_task_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(from_entity_id, to_entity_id, edge_type, role)
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_graph_edges_from_active
    ON graph_edges(from_entity_id, edge_type, state)
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_graph_edges_to_active
    ON graph_edges(to_entity_id, edge_type, state)
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_graph_edges_task
    ON graph_edges(source_agent_task_id, state)
    WHERE source_agent_task_id IS NOT NULL
    """,
    """
    CREATE TABLE IF NOT EXISTS attribute_definitions (
        id TEXT PRIMARY KEY,
        entity_type TEXT,
        key TEXT NOT NULL,
        label TEXT NOT NULL,
        value_type TEXT NOT NULL CHECK (value_type IN ('text', 'number', 'enum', 'date', 'boolean', 'entity_ref', 'json')),
        enum_values_json TEXT,
        target_entity_type TEXT,
        description TEXT NOT NULL DEFAULT '',
        is_builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ui_editable INTEGER NOT NULL DEFAULT 1,
        ui_filterable INTEGER NOT NULL DEFAULT 1
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS entity_attributes (
        id TEXT PRIMARY KEY,
        entity_id TEXT NOT NULL REFERENCES graph_entities(id) ON DELETE CASCADE,
        attr_key TEXT NOT NULL,
        value_type TEXT NOT NULL CHECK (value_type IN ('text', 'number', 'enum', 'date', 'boolean', 'entity_ref', 'json')),
        text_value TEXT,
        num_value REAL,
        date_value TEXT,
        bool_value INTEGER,
        json_value TEXT,
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'suggested', 'undone', 'dismissed')),
        origin TEXT NOT NULL DEFAULT 'system' CHECK (origin IN ('system', 'user', 'agent_auto', 'agent_suggested')),
        last_actor TEXT NOT NULL DEFAULT 'system' CHECK (last_actor IN ('system', 'user', 'agent')),
        confidence REAL NOT NULL DEFAULT 1.0,
        reason TEXT NOT NULL DEFAULT '',
        source_agent_task_id TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(entity_id, attr_key)
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_entity_attributes_key_text
    ON entity_attributes(attr_key, text_value, entity_id)
    WHERE state = 'active' AND text_value IS NOT NULL
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_entity_attributes_key_num
    ON entity_attributes(attr_key, num_value, entity_id)
    WHERE state = 'active' AND num_value IS NOT NULL
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_entity_attributes_key_date
    ON entity_attributes(attr_key, date_value, entity_id)
    WHERE state = 'active' AND date_value IS NOT NULL
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_entity_attributes_key_bool
    ON entity_attributes(attr_key, bool_value, entity_id)
    WHERE state = 'active' AND bool_value IS NOT NULL
    """,
    """
    CREATE TABLE IF NOT EXISTS entity_work_state (
        entity_id TEXT PRIMARY KEY REFERENCES graph_entities(id) ON DELETE CASCADE,
        work_state TEXT NOT NULL DEFAULT 'open' CHECK (work_state IN ('open', 'in_progress', 'waiting_user', 'waiting_external', 'done', 'canceled', 'archived')),
        waiting_on_user INTEGER NOT NULL DEFAULT 0,
        owner_session_id TEXT,
        severity_num REAL,
        priority_num REAL,
        effort_num REAL,
        due_at TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_entity_work_state_query
    ON entity_work_state(work_state, waiting_on_user, priority_num DESC, due_at ASC)
    """,
    """
    CREATE TABLE IF NOT EXISTS graph_events (
        id TEXT PRIMARY KEY,
        event_kind TEXT NOT NULL,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('entity', 'edge', 'attribute', 'view')),
        target_id TEXT NOT NULL,
        actor TEXT NOT NULL CHECK (actor IN ('system', 'user', 'agent')),
        source_agent_task_id TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_graph_events_target
    ON graph_events(target_kind, target_id, created_at DESC)
    """,
    """
    CREATE TABLE IF NOT EXISTS graph_saved_views (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        spec_json TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('system', 'user', 'agent_auto')),
        pinned INTEGER NOT NULL DEFAULT 0,
        refresh_recipe_json TEXT,
        refresh_kind TEXT NOT NULL DEFAULT 'none' CHECK (refresh_kind IN ('none', 'local_derived', 'external_sync')),
        last_refreshed_at TEXT,
        stale_after_hours INTEGER NOT NULL DEFAULT 24,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
)


def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    return {str(r[1]) for r in conn.execute(f"PRAGMA table_info({table_name})").fetchall()}


def _migrate_graph_entities_columns_locked(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "graph_entities")
    if "last_synced_at" not in cols:
        conn.execute("ALTER TABLE graph_entities ADD COLUMN last_synced_at TEXT")
    if "open_url" not in cols:
        conn.execute("ALTER TABLE graph_entities ADD COLUMN open_url TEXT")
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_graph_entities_external_synced
        ON graph_entities(entity_type, last_synced_at)
        WHERE entity_type = 'external_record' AND status = 'active'
        """
    )


def _migrate_graph_saved_views_columns_locked(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "graph_saved_views")
    if "refresh_recipe_json" not in cols:
        conn.execute("ALTER TABLE graph_saved_views ADD COLUMN refresh_recipe_json TEXT")
    if "refresh_kind" not in cols:
        conn.execute("ALTER TABLE graph_saved_views ADD COLUMN refresh_kind TEXT NOT NULL DEFAULT 'none'")
    if "last_refreshed_at" not in cols:
        conn.execute("ALTER TABLE graph_saved_views ADD COLUMN last_refreshed_at TEXT")
    if "stale_after_hours" not in cols:
        conn.execute("ALTER TABLE graph_saved_views ADD COLUMN stale_after_hours INTEGER NOT NULL DEFAULT 24")


def _migrate_attribute_definitions_table_locked(conn: sqlite3.Connection) -> None:
    cols = _table_columns(conn, "attribute_definitions")
    if "entity_type" not in cols:
        # Rebuild table inside the active transaction to replace legacy global UNIQUE(key) with type-scoped uniqueness.
        conn.execute("ALTER TABLE attribute_definitions RENAME TO attribute_definitions_legacy")
        conn.execute(
            """
            CREATE TABLE attribute_definitions (
                id TEXT PRIMARY KEY,
                entity_type TEXT,
                key TEXT NOT NULL,
                label TEXT NOT NULL,
                value_type TEXT NOT NULL CHECK (value_type IN ('text', 'number', 'enum', 'date', 'boolean', 'entity_ref', 'json')),
                enum_values_json TEXT,
                target_entity_type TEXT,
                description TEXT NOT NULL DEFAULT '',
                is_builtin INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.execute(
            """
            INSERT INTO attribute_definitions (
                id, entity_type, key, label, value_type, enum_values_json,
                target_entity_type, description, is_builtin, created_at, updated_at
            )
            SELECT
                id, NULL, key, label, value_type, enum_values_json,
                target_entity_type, description, is_builtin, created_at, updated_at
            FROM attribute_definitions_legacy
            """
        )
        conn.execute("DROP TABLE attribute_definitions_legacy")

    # Whether a field is offered in the sidebar editors and in the filter dialogs. Existing fields stay on, as they were before the switches existed.
    cols = _table_columns(conn, "attribute_definitions")
    if "ui_editable" not in cols:
        conn.execute("ALTER TABLE attribute_definitions ADD COLUMN ui_editable INTEGER NOT NULL DEFAULT 1")
    if "ui_filterable" not in cols:
        conn.execute("ALTER TABLE attribute_definitions ADD COLUMN ui_filterable INTEGER NOT NULL DEFAULT 1")

    conn.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_attribute_definitions_scope_key
        ON attribute_definitions(COALESCE(entity_type, ''), key)
        """
    )


def _seed_and_reconcile_entity_type_definitions_locked(conn: sqlite3.Connection) -> None:
    for row in BUILTIN_ENTITY_TYPE_DEFINITIONS:
        conn.execute(
            """
            INSERT OR IGNORE INTO entity_type_definitions (
                type_key, label, plural_label, description, icon_hint, is_hub, default_layout, is_builtin, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
            """,
            row,
        )

    # Preserve any legacy or custom entity_type values already stored in graph_entities on existing databases.
    existing_types = [
        str(r[0])
        for r in conn.execute("SELECT DISTINCT entity_type FROM graph_entities WHERE COALESCE(entity_type, '') != ''").fetchall()
    ]
    for etype in existing_types:
        if etype == "contact":
            ensure_contact_entity_type_locked(conn)
            continue
        pretty = etype.replace("_", " ").strip().title() or etype
        plural = pretty if pretty.endswith("s") else f"{pretty}s"
        conn.execute(
            """
            INSERT OR IGNORE INTO entity_type_definitions (
                type_key, label, plural_label, description, icon_hint, is_hub, default_layout, is_builtin, status
            ) VALUES (?, ?, ?, '', 'tag', 1, 'table', 0, 'active')
            """,
            (etype, pretty, plural),
        )


def migrate_entity_graph_tables(conn: sqlite3.Connection) -> None:
    """Create Global Entity Graph and Shared Work Ledger tables, apply idempotent upgrades, and migrate legacy contact_relationships. Runs inside SchemaManager.initialize_db transaction; must not call conn.commit()."""
    for statement in ENTITY_GRAPH_DDL_STATEMENTS:
        conn.execute(statement)

    _migrate_graph_entities_columns_locked(conn)
    _migrate_graph_saved_views_columns_locked(conn)
    _migrate_attribute_definitions_table_locked(conn)
    _seed_and_reconcile_entity_type_definitions_locked(conn)

    for row in BUILTIN_ATTRIBUTE_DEFINITIONS:
        conn.execute(
            """
            INSERT OR IGNORE INTO attribute_definitions (
                id, entity_type, key, label, value_type, enum_values_json, target_entity_type, description, is_builtin
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            row,
        )

    migrate_and_drop_contact_relationships_locked(conn)
