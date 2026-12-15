"""Schema statements for unified Task-Chain and Global Standing Rules."""

from __future__ import annotations

from typing import List


def get_agent_standing_rules_schema_statements() -> List[str]:
    """Return standing-rules tables and indexes. Every statement is idempotent so fresh and upgraded databases converge."""
    return [
        """
        CREATE TABLE IF NOT EXISTS agent_standing_rules (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL CHECK (scope IN ('chain', 'global')),
            session_id TEXT,
            title TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'agent_auto', 'agent_suggested')),
            state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'suggested', 'undone', 'archived')),
            reason TEXT NOT NULL DEFAULT '',
            promoted_from_rule_id TEXT,
            source_agent_task_id TEXT,
            last_actor TEXT NOT NULL DEFAULT 'user' CHECK (last_actor IN ('user', 'agent')),
            sort_order INTEGER NOT NULL DEFAULT 0,
            revision INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES agent_work_sessions(id) ON DELETE CASCADE,
            FOREIGN KEY (promoted_from_rule_id) REFERENCES agent_standing_rules(id) ON DELETE SET NULL,
            CHECK ((scope = 'global' AND session_id IS NULL) OR (scope = 'chain' AND session_id IS NOT NULL))
        )
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_agent_standing_rules_scope_session
        ON agent_standing_rules(scope, session_id, state, enabled, sort_order, created_at)
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_agent_standing_rules_source_task
        ON agent_standing_rules(source_agent_task_id, created_at)
        WHERE source_agent_task_id IS NOT NULL
        """,
    ]
