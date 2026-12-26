"""The state marks of an item on the Pensieve map: the open decision, the staged answer, the answer already sent, a paused run, and an unread update.

A loaded node and an item drawn only from a link (a checklist item seen from the agent task it belongs to) both wear these marks, so they are worked out in one place from the item's stored metadata and carried on the link as well as on the node.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Dict, Mapping, Optional

from .view_unread import load_unread_node_ids

# The flags a link carries when they are set. Each is a plain boolean on a node, and is left off a link when false so most links stay as small as before.
LINK_STATE_KEYS = ("pending_agent_action", "paused", "decision_pending", "decision_staged", "unread")


def parse_metadata(raw: Any) -> Dict[str, Any]:
    """An entity's stored metadata as a dict, or an empty dict when it is missing or unreadable."""
    if not raw:
        return {}
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def entity_state_flags(entity_type: Optional[str], work_state: Optional[str], meta: Mapping[str, Any]) -> Dict[str, bool]:
    """The decision, sent and paused marks of one item, from its work state and stored metadata.

    An answer sent to the agent counts as pending for the agent, and then the item no longer has a decision for the user. A paused run is stored as in progress, because it is neither finished nor waiting on the user, so the metadata says separately that it is stopped.
    """
    waiting_on_user = work_state == "waiting_user"
    pending_agent_action = bool(meta.get("pending_agent_action") or (waiting_on_user and meta.get("decision_submitted")))
    return {
        "pending_agent_action": pending_agent_action,
        "paused": bool(entity_type == "agent_task" and work_state == "in_progress" and meta.get("task_status") == "paused"),
        "decision_staged": bool(meta.get("decision_staged")) and waiting_on_user and not pending_agent_action,
        "decision_pending": bool(meta.get("decision_pending")) and waiting_on_user and not pending_agent_action,
    }


def link_state_fields(entity: Mapping[str, Any]) -> Dict[str, bool]:
    """The state marks of a linked entity as link fields, only the ones that are set."""
    return {key: True for key in LINK_STATE_KEYS if entity.get(key)}


def attach_link_state(conn: sqlite3.Connection, neighbors: Dict[str, Dict[str, Any]]) -> None:
    """Adds the state marks to entities the view did not return itself, which are drawn from a link only.

    Each neighbor needs its id, type, source table, source record, work state and stored metadata. The marks are added in place.
    """
    for neighbor in neighbors.values():
        neighbor.update(entity_state_flags(neighbor.get("entity_type"), neighbor.get("work_state"), parse_metadata(neighbor.get("metadata_json"))))
    for entity_id in load_unread_node_ids(conn, list(neighbors.values())):
        neighbors[entity_id]["unread"] = True
