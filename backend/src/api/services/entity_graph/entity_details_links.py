"""The entities an entity points at through an entity_ref field, for the sidebar attribute editor."""

from __future__ import annotations

from typing import Any, Dict, List

MAX_REFERENCE_LINKS = 50


def reference_links(conn: Any, entity_id: str) -> List[Dict[str, Any]]:
    """Active belongs_to links whose role is a field key. An entity_ref field is stored as such a link rather than as an attribute value, so the details cannot list it under `attributes`."""
    rows = conn.execute(
        """
        SELECT g.role, t.id AS target_id, t.display_name, t.entity_type
        FROM graph_edges g
        JOIN graph_entities t ON t.id = g.to_entity_id
        WHERE g.from_entity_id = ? AND g.edge_type = 'belongs_to' AND g.state = 'active' AND g.role != ''
          AND t.status = 'active'
        ORDER BY g.role ASC, t.display_name ASC
        LIMIT ?
        """,
        (entity_id, MAX_REFERENCE_LINKS),
    ).fetchall()
    return [
        {
            "key": str(row["role"]),
            "entity_id": str(row["target_id"]),
            "display_name": str(row["display_name"]),
            "entity_type": str(row["entity_type"]),
        }
        for row in rows
    ]
