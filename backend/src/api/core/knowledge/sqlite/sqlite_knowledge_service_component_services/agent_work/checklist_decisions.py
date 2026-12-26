"""Proposals an agent attaches to a checklist item and the answers a user stages or submits for them.

Both live on the item row (proposal_json and decision_json), so they share the item's revision, step log, and chain-level reads. The repository calls these helpers from inside its own write transactions.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, NamedTuple, Optional

from .checklist_records import MAX_WAITING_ON_CHARS, clip

PROPOSAL_INPUT_TYPES = ("yes_no", "selection", "choice", "text")
OPTION_INPUT_TYPES = ("selection", "choice")
DECISION_STATES = ("staged", "submitted")
CLOSED_ITEM_STATUSES = ("done", "dropped")
YES_NO_LABELS = ("Yes", "No")

MAX_PROPOSAL_JSON_CHARS = 12000
MAX_PROPOSAL_PROMPT_CHARS = 4000
MAX_PROPOSAL_DETAILS_CHARS = 8000
MAX_PROPOSAL_WHY_CHARS = 300
MAX_PROPOSAL_OPTIONS = 12
MIN_CHOICE_OPTIONS = 2
MAX_OPTION_CHARS = 4000
MAX_ANSWER_TEXT_CHARS = 4000
MAX_ANSWER_SELECTED = 20
MAX_EVENT_SUMMARY_CHARS = 160

EVENT_KINDS = ("proposal", "replaced", "staged", "unstaged", "submitted", "reverted")
DECISION_EVENT_KINDS = ("staged", "unstaged", "submitted", "reverted")


class RepoOps(NamedTuple):
    """The repository's own helpers, passed in so this module never imports the repository."""

    load_one: Callable[[sqlite3.Connection, str, str], Optional[Dict[str, Any]]]
    add_event: Callable[..., None]
    touch: Callable[[sqlite3.Connection, str], None]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_json_object(value: Any) -> Optional[Dict[str, Any]]:
    """Return the stored object, or None when the column is empty or damaged."""
    if not value:
        return None
    try:
        parsed = json.loads(value) if isinstance(value, str) else value
    except (TypeError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) and parsed else None


def _clean_options(raw: Any) -> List[str]:
    if not isinstance(raw, (list, tuple)):
        return []
    options: List[str] = []
    for entry in raw:
        # An option is refused rather than cut: a cut option reads as a different choice from the one the model wrote, and the model is never told.
        text = str(entry if entry is not None else "").strip()
        if len(text) > MAX_OPTION_CHARS:
            raise ValueError(f"an option is {len(text)} characters and the limit is {MAX_OPTION_CHARS}; shorten it, and put any longer explanation in details_markdown")
        label = text
        if label and label not in options:
            options.append(label)
    return options[:MAX_PROPOSAL_OPTIONS]


def _yes_no_label(value: Any) -> Optional[str]:
    text = str(value or "").strip().lower()
    for label in YES_NO_LABELS:
        if text == label.lower():
            return label
    return None


def _selected_values(raw: Any) -> List[str]:
    if raw is None:
        return []
    values = raw if isinstance(raw, (list, tuple)) else [raw]
    return [clip(value, MAX_OPTION_CHARS) for value in values if clip(value, MAX_OPTION_CHARS)]


def normalize_answer(proposal: Dict[str, Any], raw: Any) -> Dict[str, Any]:
    """Validate a user's answer against the proposal it answers. Raises ValueError with a message safe to show the user."""
    if isinstance(raw, str):
        raw = {"text": raw} if proposal["input_type"] == "text" else {"selected": [raw]}
    if not isinstance(raw, dict):
        raise ValueError("The answer must be an object with selected and text.")
    input_type = proposal["input_type"]
    text = clip(raw.get("text"), MAX_ANSWER_TEXT_CHARS)
    selected = _selected_values(raw.get("selected"))[:MAX_ANSWER_SELECTED]
    if input_type == "yes_no":
        labels = [_yes_no_label(value) for value in selected]
        if any(label is None for label in labels):
            raise ValueError("Answer Yes or No.")
        selected = [label for label in labels if label]
        if len(selected) > 1:
            raise ValueError("Pick either Yes or No.")
    elif input_type in OPTION_INPUT_TYPES:
        # A proposal saved before options were trimmed after the cut can hold one that ends in a space. The answer arrives trimmed, so it is matched ignoring that and stored as the proposal spells it, which keeps the card's own comparison with its options true.
        stored_options = {option.strip(): option for option in proposal["options"]}
        selected = [stored_options.get(value.strip(), value) for value in selected]
        unknown = [value for value in selected if value not in proposal["options"]]
        if unknown:
            raise ValueError("That choice is no longer one of the options.")
        if len(selected) > 1 and not proposal["allow_multiple"]:
            raise ValueError("Pick one option.")
    else:
        selected = []
    if input_type == "text":
        if not text:
            raise ValueError("Write an answer.")
    elif not selected and not text:
        raise ValueError("Choose an option or write an answer.")
    return {"selected": selected, "text": text}


def _suggested_answer(input_type: str, options: List[str], allow_multiple: bool, raw: Any) -> Dict[str, Any]:
    """The agent's recommended answer in the same shape as a user's answer, or an empty answer when the suggestion does not fit."""
    empty: Dict[str, Any] = {"selected": [], "text": ""}
    if isinstance(raw, dict):
        # The checklist tool documents the suggestion in the same shape as an answer, so accept that shape as well as a bare value.
        raw = raw.get("text") if input_type == "text" else raw.get("selected") or raw.get("text")
    if raw is None or raw == "" or raw == []:
        return empty
    if input_type == "text":
        return {"selected": [], "text": clip(raw if isinstance(raw, str) else "", MAX_ANSWER_TEXT_CHARS)}
    values = _selected_values(raw)
    if input_type == "yes_no":
        label = _yes_no_label(values[0]) if values else None
        return {"selected": [label], "text": ""} if label else empty
    kept = [value for value in values if value in options]
    if not allow_multiple:
        kept = kept[:1]
    return {"selected": kept, "text": ""}


def normalize_proposal(raw: Any) -> Dict[str, Any]:
    """Validate a proposal from the model. Raises ValueError with a message the model can act on."""
    if not isinstance(raw, dict):
        raise ValueError("proposal must be an object with a prompt")
    prompt = str(raw.get("prompt") if raw.get("prompt") is not None else "").strip()
    if len(prompt) > MAX_PROPOSAL_PROMPT_CHARS:
        raise ValueError(f"the prompt is {len(prompt)} characters and the limit is {MAX_PROPOSAL_PROMPT_CHARS}; shorten the question, and put the background in details_markdown")
    if not prompt:
        raise ValueError("proposal needs a prompt: the question or action the user decides on")
    input_type = str(raw.get("input_type") or ("selection" if raw.get("options") else "yes_no")).strip().lower()
    if input_type not in PROPOSAL_INPUT_TYPES:
        raise ValueError(f"proposal input_type must be one of {', '.join(PROPOSAL_INPUT_TYPES)}")
    options = _clean_options(raw.get("options")) if input_type in OPTION_INPUT_TYPES else []
    if input_type in OPTION_INPUT_TYPES and len(options) < MIN_CHOICE_OPTIONS:
        raise ValueError("a selection or choice proposal needs at least two options; use yes_no or text otherwise")
    allow_multiple = bool(raw.get("allow_multiple")) and input_type in OPTION_INPUT_TYPES
    details = str(raw.get("details_markdown") or "").strip()
    if len(details) > MAX_PROPOSAL_DETAILS_CHARS:
        raise ValueError(
            f"details_markdown is {len(details)} characters and the limit is {MAX_PROPOSAL_DETAILS_CHARS}; shorten the draft or keep only its first part and say it is cut"
        )
    proposal = {
        "prompt": prompt,
        "input_type": input_type,
        "options": options,
        "allow_multiple": allow_multiple,
        "details_markdown": details,
        "suggested": _suggested_answer(input_type, options, allow_multiple, raw.get("suggested")),
    }
    why = " ".join(str(raw.get("why_user_decides") or "").split())
    if len(why) > MAX_PROPOSAL_WHY_CHARS:
        raise ValueError(f"why_user_decides is {len(why)} characters and the limit is {MAX_PROPOSAL_WHY_CHARS}; keep it to one sentence")
    if why:
        proposal["why_user_decides"] = why
    if len(json.dumps(proposal, ensure_ascii=False)) > MAX_PROPOSAL_JSON_CHARS:
        raise ValueError(f"the proposal is longer than {MAX_PROPOSAL_JSON_CHARS} characters in total; shorten it")
    return proposal


def agent_proposal_gaps(proposal: Dict[str, Any]) -> List[str]:
    """What a proposal written by the agent must still say, as corrections the model can act on. Cards raised by the user's own tools and by older rows are not held to this."""
    gaps: List[str] = []
    if not proposal.get("why_user_decides"):
        gaps.append(
            "why_user_decides: one sentence saying what only the user can decide here (for example that it sends a message to a client, changes production, or spends money). "
            "If you cannot write that sentence, take the step yourself and report it instead of asking."
        )
    suggested = proposal.get("suggested") or {}
    if proposal.get("input_type") != "text" and not suggested.get("selected"):
        gaps.append("suggested: your recommended answer, committed to one choice, such as {\"selected\": [\"Yes\"]}. A card without a recommendation hands the whole decision back to the user.")
    return gaps


def proposal_state(item: Dict[str, Any]) -> Optional[str]:
    """pending, staged or submitted for an item with a proposal, or None without one. A decision made on an older proposal does not count."""
    proposal = item.get("proposal")
    if not proposal:
        return None
    decision = item.get("decision")
    if decision and int(decision.get("proposal_revision") or 0) == int(proposal.get("revision") or 0):
        return "submitted" if decision.get("state") == "submitted" else "staged"
    return "pending"


def submitted_decision(item: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Return the active submitted user decision for an item, or None when no submitted decision applies."""
    if proposal_state(item) != "submitted":
        return None
    decision = item.get("decision")
    return decision if isinstance(decision, dict) else None


def decision_awaits_agent(item: Dict[str, Any]) -> bool:
    """True while the user's submitted decision on the item's current proposal is still in flight, so the agent has not yet acted on it. Once the agent has acted, the decision is history: the proposal was answered, and the item may be waiting on the user again for something the agent asked in its own words."""
    if proposal_state(item) != "submitted":
        return False
    decision = item.get("decision")
    return not (isinstance(decision, dict) and decision.get("acted_at"))


def _timestamp_key(value: Any) -> str:
    """Normalize ISO (YYYY-MM-DDTHH:MM:SSZ) and SQLite (YYYY-MM-DD HH:MM:SS) UTC timestamps for ordering."""
    text = str(value or "").strip()
    if len(text) < 19:
        return ""
    return text[:19].replace("T", " ")


def has_unacted_submitted_decision(item: Dict[str, Any]) -> bool:
    """True when an open item carries a submitted user decision that the agent has not yet updated the item for."""
    if item.get("status") in CLOSED_ITEM_STATUSES or item.get("archived_at"):
        return False
    decision = submitted_decision(item)
    if decision is None:
        return False
    if decision.get("acted_at"):
        return False
    if item.get("status") == "waiting_user":
        return True
    updated_key = _timestamp_key(item.get("updated_at"))
    submitted_key = _timestamp_key(decision.get("submitted_at"))
    if updated_key and submitted_key and updated_key > submitted_key:
        return False
    return True


def mark_decision_acted(
    decision: Optional[Dict[str, Any]],
    *,
    agent_task_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Return a copy of a submitted decision stamped as acted on, or None when no stamp is needed."""
    if not isinstance(decision, dict) or decision.get("state") != "submitted" or decision.get("acted_at"):
        return None
    return {
        **decision,
        "acted_at": _now(),
        "acted_by_task_id": agent_task_id or "",
    }


def answer_summary(answer: Dict[str, Any]) -> str:
    parts = [*answer.get("selected", [])]
    if answer.get("text"):
        parts.append(answer["text"])
    return clip("; ".join(parts), MAX_EVENT_SUMMARY_CHARS)


def _row(conn: sqlite3.Connection, session_id: str, item_id: str) -> Optional[sqlite3.Row]:
    return conn.execute(
        "SELECT status, revision, proposal_json, decision_json FROM agent_checklist_items WHERE id = ? AND session_id = ?",
        (item_id, session_id),
    ).fetchone()


def _bump(conn: sqlite3.Connection, item_id: str, assignments: str, params: List[Any]) -> None:
    conn.execute(
        f"UPDATE agent_checklist_items SET {assignments}, revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [*params, item_id],
    )


def apply_proposal(
    conn: sqlite3.Connection,
    ops: RepoOps,
    *,
    session_id: str,
    item_id: str,
    proposal: Dict[str, Any],
    agent_task_id: Optional[str],
) -> Optional[Dict[str, Any]]:
    """Attach a normalized proposal, replacing any earlier one. The item waits on the user. None when the item is not in the session."""
    row = _row(conn, session_id, item_id)
    if row is None:
        return None
    if row["status"] in CLOSED_ITEM_STATUSES:
        raise ValueError("that item is already closed; reopen it with update before proposing a decision for it")
    earlier = parse_json_object(row["proposal_json"])
    stored = {
        **proposal,
        "revision": int(earlier.get("revision") or 0) + 1 if earlier else 1,
        "proposed_at": _now(),
        "proposed_by_task_id": agent_task_id or "",
    }
    decision = parse_json_object(row["decision_json"])
    consumed = bool(decision and decision.get("state") == "submitted")
    _bump(
        conn, item_id,
        "proposal_json = ?, decision_json = CASE WHEN ? THEN '' ELSE decision_json END, status = 'waiting_user', "
        "waiting_on = ?, updated_by_task_id = COALESCE(?, updated_by_task_id)",
        [json.dumps(stored, ensure_ascii=False), 1 if consumed else 0, clip(proposal["prompt"], MAX_WAITING_ON_CHARS), agent_task_id],
    )
    conn.execute("UPDATE agent_checklists SET closed_at = NULL WHERE session_id = ?", (session_id,))
    ops.add_event(
        conn, item_id=item_id, session_id=session_id, agent_task_id=agent_task_id,
        kind="replaced" if earlier else "proposal", actor="agent", text=proposal["prompt"],
    )
    ops.touch(conn, session_id)
    return ops.load_one(conn, session_id, item_id)


def stage_decision(
    conn: sqlite3.Connection,
    ops: RepoOps,
    *,
    session_id: str,
    item_id: str,
    answer: Any,
    proposal_revision: int,
    expected_revision: Optional[int],
    agent_task_id: Optional[str],
) -> Optional[Dict[str, Any]]:
    """Save the user's answer as staged. Returns {"item": ...}, {"conflict": True, "current": ...}, or {"error": ...}; None when the item is missing."""
    row = _row(conn, session_id, item_id)
    if row is None:
        return None
    current = ops.load_one(conn, session_id, item_id)
    proposal = parse_json_object(row["proposal_json"])
    if proposal is None:
        return {"error": "Basil has not proposed anything for this item."}
    if row["status"] in CLOSED_ITEM_STATUSES:
        return {"error": "This item is already closed."}
    if int(proposal.get("revision") or 0) != int(proposal_revision):
        return {"conflict": True, "current": current}
    if expected_revision is not None and int(expected_revision) != row["revision"]:
        return {"conflict": True, "current": current}
    decision = parse_json_object(row["decision_json"])
    if decision and decision.get("state") == "submitted" and int(decision.get("proposal_revision") or 0) == int(proposal_revision):
        return {"error": "This decision was already sent to Basil."}
    clean = normalize_answer(proposal, answer)
    stored = {"state": "staged", "answer": clean, "proposal_revision": int(proposal_revision), "decided_at": _now()}
    _bump(conn, item_id, "decision_json = ?", [json.dumps(stored, ensure_ascii=False)])
    ops.add_event(
        conn, item_id=item_id, session_id=session_id, agent_task_id=agent_task_id,
        kind="staged", actor="user", text=answer_summary(clean),
    )
    ops.touch(conn, session_id)
    return {"item": ops.load_one(conn, session_id, item_id)}


def unstage_decision(
    conn: sqlite3.Connection,
    ops: RepoOps,
    *,
    session_id: str,
    item_id: str,
    agent_task_id: Optional[str],
) -> Optional[Dict[str, Any]]:
    """Remove a staged answer. A submitted one cannot be removed this way. None when the item is missing."""
    row = _row(conn, session_id, item_id)
    if row is None:
        return None
    decision = parse_json_object(row["decision_json"])
    if decision is None:
        return {"item": ops.load_one(conn, session_id, item_id), "changed": False}
    if decision.get("state") == "submitted":
        return {"error": "This decision was already sent to Basil."}
    _bump(conn, item_id, "decision_json = ''", [])
    ops.add_event(conn, item_id=item_id, session_id=session_id, agent_task_id=agent_task_id, kind="unstaged", actor="user")
    ops.touch(conn, session_id)
    return {"item": ops.load_one(conn, session_id, item_id), "changed": True}


def _submit_problem(row: Optional[sqlite3.Row]) -> Optional[str]:
    """Why a decision cannot be submitted, or None when it can."""
    if row is None:
        return "not_found"
    if row["status"] in CLOSED_ITEM_STATUSES:
        return "closed"
    proposal = parse_json_object(row["proposal_json"])
    decision = parse_json_object(row["decision_json"])
    if proposal is None:
        return "no_proposal"
    if decision is None:
        return "not_staged"
    if decision.get("state") == "submitted":
        return "already_submitted"
    if int(decision.get("proposal_revision") or 0) != int(proposal.get("revision") or 0):
        return "replaced"
    return None


def submit_decisions(
    conn: sqlite3.Connection,
    ops: RepoOps,
    *,
    session_id: str,
    item_ids: List[str],
    agent_task_id: Optional[str],
) -> Dict[str, Any]:
    """Mark every valid staged decision submitted in one transaction. Invalid ones are reported and the rest go through."""
    submitted: List[Dict[str, Any]] = []
    skipped: List[Dict[str, str]] = []
    for item_id in dict.fromkeys(item_ids):
        row = _row(conn, session_id, item_id)
        problem = _submit_problem(row)
        if problem:
            skipped.append({"item_id": item_id, "reason": problem})
            continue
        decision = parse_json_object(row["decision_json"]) or {}
        decision.update({"state": "submitted", "submitted_at": _now()})
        _bump(conn, item_id, "decision_json = ?", [json.dumps(decision, ensure_ascii=False)])
        ops.add_event(
            conn, item_id=item_id, session_id=session_id, agent_task_id=agent_task_id,
            kind="submitted", actor="user", text=answer_summary(decision.get("answer") or {}),
        )
        item = ops.load_one(conn, session_id, item_id)
        if item:
            submitted.append(item)
    if submitted:
        ops.touch(conn, session_id)
    return {"submitted": submitted, "skipped": skipped}


def revert_decisions(
    conn: sqlite3.Connection,
    ops: RepoOps,
    *,
    session_id: str,
    item_ids: List[str],
    agent_task_id: Optional[str],
) -> Dict[str, Any]:
    """Return submitted decisions to staged, after a failed delivery or when the user takes one back."""
    reverted: List[Dict[str, Any]] = []
    skipped: List[Dict[str, str]] = []
    for item_id in dict.fromkeys(item_ids):
        row = _row(conn, session_id, item_id)
        if row is None:
            skipped.append({"item_id": item_id, "reason": "not_found"})
            continue
        decision = parse_json_object(row["decision_json"])
        if decision is None or decision.get("state") != "submitted":
            skipped.append({"item_id": item_id, "reason": "not_submitted"})
            continue
        decision["state"] = "staged"
        decision.pop("submitted_at", None)
        decision.pop("acted_at", None)
        decision.pop("acted_by_task_id", None)
        _bump(conn, item_id, "decision_json = ?", [json.dumps(decision, ensure_ascii=False)])
        ops.add_event(
            conn, item_id=item_id, session_id=session_id, agent_task_id=agent_task_id,
            kind="reverted", actor="user", text=answer_summary(decision.get("answer") or {}),
        )
        item = ops.load_one(conn, session_id, item_id)
        if item:
            reverted.append(item)
    if reverted:
        ops.touch(conn, session_id)
    return {"reverted": reverted, "skipped": skipped}
