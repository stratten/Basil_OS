"""Which graph edges are projections of a record's own data, as opposed to links that exist only in the graph.

A record-backed edge is rewritten by the sync on every change to its record, so removing it in the graph would only be undone. It is removed by editing or deleting the record. Every other edge is a graph-only link: the owner can remove it and it stays removed.
"""

from __future__ import annotations


def is_record_backed_edge(*, edge_type: str, role: str, origin: str, from_entity_type: str, to_entity_type: str) -> bool:
    """True when `sync.py` writes this edge from a record, false for a link that exists only in the graph."""
    if origin != "system":
        return False
    if edge_type == "belongs_to" and role == "session":
        return from_entity_type == "checklist_item" and to_entity_type == "agent_task"
    if edge_type == "touches" and from_entity_type == "checklist_item":
        return to_entity_type == "external_record"
    if edge_type == "derived_from":
        return from_entity_type == "todo"
    if edge_type == "touches" and role == "reference":
        return from_entity_type == "todo" and to_entity_type == "external_record"
    return False
