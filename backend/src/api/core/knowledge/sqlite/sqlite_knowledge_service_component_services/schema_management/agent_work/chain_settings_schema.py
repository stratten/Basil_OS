"""Schema statements for per-chain agent settings such as the independence level."""

from __future__ import annotations

from typing import List

AGENT_CHAIN_SETTINGS_TABLE_STATEMENT = """
CREATE TABLE IF NOT EXISTS agent_chain_settings (
    root_task_id TEXT PRIMARY KEY,
    independence_level TEXT NOT NULL CHECK (independence_level IN ('careful', 'balanced', 'independent')),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)
"""


def get_agent_chain_settings_schema_statements() -> List[str]:
    """Return the chain-settings table statement. It is idempotent so fresh and upgraded databases converge."""
    return [AGENT_CHAIN_SETTINGS_TABLE_STATEMENT]
