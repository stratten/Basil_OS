"""Turns a TaskSnapshot into protocol documents through a closed allowlist, then redacts every free-text field.

The allowlist (only the fields written here) is the security boundary. ``redact_secrets`` is a second line because it is a pattern matcher.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from api.core.security.secret_redaction import redact_secrets

from .canonical import canonical_json_bytes, sha256_hex
from .ports import TaskSnapshot, TurnEntry, WaitingEntry
from .schemas import BODY_LIMITS, MAX_RECENT_TURNS, MAX_TURNS_PER_PAGE

TURN_PAGE_SIZE = 10
RECENT_FLOOR = 20  # at least this many of the newest turns stay inline in the state document
MAX_WAITING_PUBLISHED = 50
RECENT_TEXT_LIMIT = 3000
PAGE_TEXT_LIMIT = 6000
DETAIL_LIMIT = 4000
NEEDS_DESKTOP = "This needs you at the desktop. A sensitive value is never answered from a phone."
_EMPTY_HASH = ""


def action_hash(action: Dict[str, Any]) -> str:
    """SHA-256 of the canonical JSON of the action object the phone was shown (Companion 4, section Action objects for hashing)."""
    return sha256_hex(canonical_json_bytes(action))


def _clean(text: Optional[str], limit: int) -> str:
    if not text:
        return ""
    cleaned = redact_secrets(str(text))
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1] + "\u2026"


def _waiting(entry: WaitingEntry) -> Dict[str, Any]:
    item: Dict[str, Any] = {
        "item_id": entry.item_id,
        "kind": entry.kind,
        "summary": _clean(entry.summary, 2000),
        "detail": _clean(entry.detail, DETAIL_LIMIT),
        "risk": entry.risk,
        "action_hash": action_hash(entry.action),
        "expected_revision": entry.expected_revision,
        "created_at": entry.created_at,
        "expires_at": entry.expires_at,
    }
    if entry.sensitive:
        item["summary"] = NEEDS_DESKTOP
        item["detail"] = ""
        item["action_hash"] = _EMPTY_HASH
        return item
    if entry.kind == "checklist_decision" and entry.options is not None:
        item["options"] = [{"value": _clean(value, 200) or "-", "label": _clean(label, 200)} for value, label in entry.options[:25]]
    if entry.kind == "provider_interaction" and entry.fields is not None:
        item["fields"] = [_field(field) for field in entry.fields[:20]]
    return item


def _field(field: Dict[str, Any]) -> Dict[str, Any]:
    kind = "choice" if field.get("kind") == "choice" and field.get("choices") else "text"
    choices = [_clean(str(choice), 200) for choice in field.get("choices", [])[:25]] if kind == "choice" else []
    return {
        "name": _clean(str(field.get("name", "")), 128) or "value",
        "label": _clean(str(field.get("label", "")), 200),
        "required": bool(field.get("required", False)),
        "kind": kind,
        "choices": [choice for choice in choices if choice] if kind == "choice" else [],
    }


def _turn(turn: TurnEntry, limit: int) -> Dict[str, Any]:
    return {"turn_id": turn.turn_id, "role": turn.role, "text": _clean(turn.text, limit), "at": turn.at}


def page_layout(turn_count: int) -> tuple[int, int]:
    """(full pages, first inline index). Pages hold ten turns each and never change once published, so the inline window never has a gap."""
    pages = max(0, (turn_count - RECENT_FLOOR) // TURN_PAGE_SIZE)
    return pages, pages * TURN_PAGE_SIZE


def turn_page_bodies(snapshot: TaskSnapshot) -> List[Dict[str, Any]]:
    pages, _ = page_layout(len(snapshot.turns))
    bodies = []
    for index in range(pages):
        chunk = snapshot.turns[index * TURN_PAGE_SIZE : (index + 1) * TURN_PAGE_SIZE]
        assert len(chunk) <= MAX_TURNS_PER_PAGE
        bodies.append({"task_id": snapshot.task_id, "page": index + 1, "turns": [_turn(turn, PAGE_TEXT_LIMIT) for turn in chunk]})
    return bodies


def task_state_body(snapshot: TaskSnapshot, executor_peer_id: str, origin_peer_id: str) -> Dict[str, Any]:
    pages, first_inline = page_layout(len(snapshot.turns))
    recent = snapshot.turns[first_inline:]
    assert len(recent) <= MAX_RECENT_TURNS
    waiting = [_waiting(entry) for entry in snapshot.waiting[:MAX_WAITING_PUBLISHED]]
    answerable = any(item["action_hash"] for item in waiting)
    controls = {
        "can_pause": snapshot.can_pause,
        "can_resume": snapshot.can_resume,
        "can_cancel": snapshot.can_cancel,
        "can_send_note": snapshot.can_send_note,
        "can_retry": snapshot.can_retry,
        "can_answer": answerable,
    }
    body: Dict[str, Any] = {
        "task": {
            "task_id": snapshot.task_id,
            "root_task_id": snapshot.task_id,
            "title": _clean(snapshot.title, 500),
            "status": snapshot.status,
            "owner_peer_id": executor_peer_id,
            "origin_peer_id": origin_peer_id,
            "origin_platform": snapshot.origin_platform,
            "created_at": snapshot.created_at,
            "updated_at": snapshot.updated_at,
        },
        "waiting": waiting,
        "turns": {"total": len(snapshot.turns), "older_pages": pages, "recent": [_turn(turn, RECENT_TEXT_LIMIT) for turn in recent]},
        "checklist": {
            "open_count": sum(1 for item in snapshot.checklist if item.status not in ("done", "archived", "skipped")),
            "items": [
                {"item_id": item.item_id, "title": _clean(item.title, 500), "status": item.status} for item in snapshot.checklist[:50]
            ],
        },
        "links": [
            {
                "entity_kind": _clean(link.get("entity_kind", ""), 64) or "entity",
                "display_name": _clean(link.get("display_name", ""), 200),
                "canonical_ref": _clean(link.get("canonical_ref", ""), 500),
            }
            for link in snapshot.links[:20]
        ],
        "result": {
            "summary": None if snapshot.result_summary is None else _clean(snapshot.result_summary, 16000),
            "artifacts": [
                {"artifact_id": a.artifact_id, "name": _clean(a.name, 256), "kind": _clean(a.kind, 64), "size_bytes": a.size_bytes}
                for a in snapshot.artifacts[:50]
            ],
        },
        "controls": controls,
    }
    return _fit(body)


def _fit(body: Dict[str, Any]) -> Dict[str, Any]:
    """Shrinks free text until the body fits its limit. Authorization data (hashes, ids, options) is never shortened."""
    limit = BODY_LIMITS["task_state"]
    for text_limit in (RECENT_TEXT_LIMIT, 1000, 300):
        if len(canonical_json_bytes(body)) <= limit:
            return body
        for turn in body["turns"]["recent"]:
            turn["text"] = turn["text"][:text_limit]
        for item in body["waiting"]:
            item["detail"] = item["detail"][:text_limit]
        if body["result"]["summary"]:
            body["result"]["summary"] = body["result"]["summary"][: max(text_limit * 4, 1000)]
    return body


def index_entry(snapshot: TaskSnapshot, state_revision: int) -> Dict[str, Any]:
    kinds: List[str] = []
    for entry in snapshot.waiting:
        if entry.kind not in kinds:
            kinds.append(entry.kind)
    return {
        "task_id": snapshot.task_id,
        "title": _clean(snapshot.title, 500),
        "status": snapshot.status,
        "updated_at": snapshot.updated_at,
        "waiting_count": len(snapshot.waiting),
        "waiting_kinds": kinds,
        "origin_platform": snapshot.origin_platform,
        "state_revision": state_revision,
    }
