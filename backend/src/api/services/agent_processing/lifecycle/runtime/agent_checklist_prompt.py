"""The bounded per-turn checklist block that is pushed into the model's prompt.

The checklist is state, so the model is shown it every turn instead of being trusted to pull it. The block has a hard size cap that scales with the model's prompt budget, so a long list or a long notes document can never crowd out a small model's window.
"""

from __future__ import annotations

from typing import Any, Dict, Iterable, List, Optional

from .agent_checklist_ids import ITEM_ID_PREFIX
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import (
    answer_summary,
    has_unacted_submitted_decision,
    proposal_state,
    submitted_decision,
)

CHARS_PER_TOKEN = 3
CHECKLIST_BUDGET_SHARE = 0.03
NOTES_BUDGET_SHARE = 0.02
CHECKLIST_MIN_CHARS = 600
CHECKLIST_MAX_CHARS = 12000
CHECKLIST_DEFAULT_CHARS = 1500
NOTES_INLINE_MAX_CHARS = 1500
COMPACT_MAX_CHARS = 560
COMPACT_ITEM_COUNT = 3
TITLE_CLIP_CHARS = 80
COMPACT_TITLE_CLIP_CHARS = 60
WAITING_CLIP_CHARS = 60
DECISION_INLINE_CLIP_CHARS = 100
SHORT_ID_CHARS = 8
LEDGER_HINT_MIN_ITEMS = 3
QUIET_MIN_PRIOR_TURNS = 2
_MAX_UNACTED_IDS_IN_CALLOUT = 12
_TRUNCATION_RESERVE_CHARS = 190

_PROPOSAL_MARKERS = {
    "pending": "your proposal is awaiting the user's decision",
    "staged": "the user is deciding on your proposal",
    "submitted": "the user's decision was sent to you; check it still holds, then act and update this item",
}
_STATUS_PRIORITY = {"in_progress": 0, "pending": 1, "waiting_user": 3, "waiting_external": 4}
_UNACTED_DECISION_PRIORITY = 2
_CARRIED_NOTES_LABEL = "carried from the previous run, verify before relying on it"


def short_id(item_id: str) -> str:
    return f"{ITEM_ID_PREFIX}{str(item_id)[:SHORT_ID_CHARS]}"


def build_ledger_hint() -> str:
    """One line for a task whose checklist is empty although the coverage ledger already holds discovered records."""
    return (
        "CHECKLIST (empty). The coverage ledger already holds records found earlier in this chain, "
        "but the user sees only the checklist. Add one checklist item for the outcome each record needs (handled, decided, or followed up), "
        "with a reference to its thread or record, all in one call with items, and keep each item open until that outcome has really happened."
    )


def build_mid_run_cue() -> str:
    """Sent once, after a tool result, when the run has found a set of records and the checklist is still empty."""
    return (
        "CHECKLIST CHECK: your tools have returned a set of records, and this task's checklist is still empty. "
        "The user follows what still needs to happen only through the checklist. If these records each need an outcome (handled, decided, or followed up), "
        "call checklist add now with one item per record for that outcome, naming its thread or record, all in one call with items. Use a single batch item only if the set is larger than about 10. "
        "An item is an outcome, never your own action, and stays open until the outcome has really happened; a proposal or draft leaves it open, and waiting_user is only for an item where you have asked the user for a decision or information that available tools cannot determine. "
        "When a waiting_user item in the current focus asks for a concrete decision, approval, choice, or draft review, inspect any tool-discoverable facts first and attach a proposal (prompt, input_type, options, suggested, details_markdown) so it appears in the Decisions view; omit proposal when the item is an open-ended action the user must take outside the app (such as making a phone call). "
        "If this request needs no such tracking, carry on and do not mention this message."
    )


def build_empty_checklist_review() -> str:
    """Sent at most once, in place of a final answer, when the run found records but never created a checklist item."""
    return (
        "CHECKLIST CHECK (asked once, before your final answer): this run found a set of records but the checklist has no items, "
        "and the user sees only the checklist. If your answer covers several records, call checklist add now with one item per record for the outcome it needs "
        "(one batch item only if the set is larger than about 10, all in one call with items), set each to its true status (done only if the outcome already happened, waiting_user with waiting_on only for a decision or information you are asking the user for that available tools cannot determine, pending or in_progress if the next step is yours, or dropped), "
        "and attach a proposal on any waiting_user item in the current focus that asks for a concrete decision, approval, choice, or draft review (after verifying tool-discoverable facts first; omit proposal for open-ended user actions such as making a phone call), "
        "then give your final answer again. If no tracking applies to this request, give the same final answer again. Do not mention this check in your answer."
    )


def _clip(text: Any, limit: int) -> str:
    value = " ".join(str(text or "").split())
    return value if len(value) <= limit else value[: limit - 1].rstrip() + "…"


def _budget_chars(prompt_budget_tokens: Optional[int], share: float) -> Optional[int]:
    if not prompt_budget_tokens:
        return None
    return int(prompt_budget_tokens * CHARS_PER_TOKEN * share)


def _counts_line(counts: Dict[str, int]) -> str:
    parts = [f"{counts['done']} of {counts['total']} done"]
    if counts.get("waiting_user"):
        parts.append(f"{counts['waiting_user']} waiting on the user")
    if counts.get("waiting_external"):
        parts.append(f"{counts['waiting_external']} waiting on others")
    return ", ".join(parts)


def _proposal_marker(item: Dict[str, Any]) -> str:
    state = proposal_state(item)
    if not state:
        return ""
    if state != "submitted":
        return _PROPOSAL_MARKERS.get(state, "")
    if not has_unacted_submitted_decision(item):
        return "the user's decision was acted on"
    decision = submitted_decision(item)
    summary = _clip(answer_summary((decision or {}).get("answer") or {}), DECISION_INLINE_CLIP_CHARS)
    if summary:
        return f'the user\'s decision was sent to you: "{summary}"; verify it still holds, act, and update this item'
    return _PROPOSAL_MARKERS["submitted"]


def _item_line(item: Dict[str, Any], title_limit: int) -> str:
    line = f"- [{item['status']}] {_clip(item['title'], title_limit)} (id {short_id(item['id'])})"
    if item.get("required"):
        line += " required"
    if item["status"] in ("waiting_user", "waiting_external") and item.get("waiting_on"):
        line += f", waiting on: {_clip(item['waiting_on'], WAITING_CLIP_CHARS)}"
    marker = _proposal_marker(item)
    if marker:
        line += f" ({marker})"
    if item.get("last_actor") == "user":
        line += " (edited by the user)"
    return line


def _open_sort_key(item: Dict[str, Any]) -> tuple[int, int]:
    priority = _UNACTED_DECISION_PRIORITY if item["status"] == "waiting_user" and has_unacted_submitted_decision(item) else _STATUS_PRIORITY[item["status"]]
    return (priority, item.get("sort_order", 0))


def _ranked_open_items(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    open_items = [item for item in items if item["status"] in _STATUS_PRIORITY and not item.get("archived_at")]
    return sorted(open_items, key=_open_sort_key)


def _quiet_open_items(
    ranked: List[Dict[str, Any]],
    *,
    recent_task_ids: Optional[Iterable[str]],
    prior_turn_count: int,
) -> List[Dict[str, Any]]:
    """Open pending/in_progress items untouched across recent turns, excluding user-edited items, waiting_user items, and unacted decisions."""
    if prior_turn_count < QUIET_MIN_PRIOR_TURNS or not recent_task_ids:
        return []
    recent = {str(task_id).strip() for task_id in recent_task_ids if str(task_id or "").strip()}
    if not recent:
        return []
    quiet: List[Dict[str, Any]] = []
    for item in ranked:
        if item.get("status") == "waiting_user" or has_unacted_submitted_decision(item) or item.get("last_actor") == "user":
            continue
        last_task = str(item.get("updated_by_task_id") or item.get("created_by_task_id") or "").strip()
        if last_task and last_task not in recent:
            quiet.append(item)
    return quiet


def _more_open_items_line(hidden: List[Dict[str, Any]]) -> str:
    by_status: Dict[str, int] = {}
    hidden_unacted = 0
    for item in hidden:
        status = str(item.get("status") or "pending")
        by_status[status] = by_status.get(status, 0) + 1
        if has_unacted_submitted_decision(item):
            hidden_unacted += 1
    breakdown = [f"{by_status[name]} {name}" for name in ("in_progress", "pending", "waiting_user", "waiting_external") if by_status.get(name)]
    if hidden_unacted:
        breakdown.append(f"{hidden_unacted} with unacted user decisions")
    detail = f" ({', '.join(breakdown)})" if breakdown else ""
    return f"- and {len(hidden)} more open items not shown here{detail}; call checklist list while working so nothing is missed."


def _advisory_lines(unacted_items: List[Dict[str, Any]], quiet_items: List[Dict[str, Any]]) -> List[str]:
    lines: List[str] = []
    if unacted_items:
        shown_ids = [short_id(item["id"]) for item in unacted_items[:_MAX_UNACTED_IDS_IN_CALLOUT]]
        suffix = f" (+{len(unacted_items) - len(shown_ids)} more)" if len(unacted_items) > len(shown_ids) else ""
        lines.append(
            f"UNACTED USER DECISIONS ({len(unacted_items)}): saved user answers await action on {', '.join(shown_ids)}{suffix} "
            f"(including any from an earlier or interrupted turn). Call checklist get or checklist list (view=\"full\") to read each decision, verify it still holds, act, and update the item."
        )
    if quiet_items:
        lines.append(
            f"QUIET OPEN ITEMS ({len(quiet_items)} untouched in recent turns): silence does not close items. "
            "While working, check them with checklist list, positively confirm whether any are already done, drop items that no longer apply, and refocus stale titles or details if scope shifted (a title names the current outcome in one short phrase; progress goes in note, never in the title)."
        )
    return lines


def _notes_line(notes: Dict[str, Any], prompt_budget_tokens: Optional[int]) -> str:
    content = str(notes.get("content") or "")
    if not content:
        return ""
    allowed = _budget_chars(prompt_budget_tokens, NOTES_BUDGET_SHARE)
    inline_limit = NOTES_INLINE_MAX_CHARS if allowed is None else min(NOTES_INLINE_MAX_CHARS, allowed)
    label = "NOTES"
    if notes.get("carried_from_task_id") and notes.get("updated_by") == "system":
        label += f" ({_CARRIED_NOTES_LABEL})"
    elif notes.get("updated_by") == "user":
        label += " (last edited by the user)"
    if len(content) <= inline_limit:
        return f"{label}:\n{content}"
    return f"{label}: {len(content)} characters, too long to show here. Read them with checklist_notes (action read) when you need them."


def build_checklist_prompt_section(
    items: List[Dict[str, Any]],
    counts: Dict[str, int],
    notes: Dict[str, Any],
    *,
    prompt_budget_tokens: Optional[int],
    closed: bool = False,
    recent_task_ids: Optional[Iterable[str]] = None,
    prior_turn_count: int = 0,
) -> str:
    """Return the checklist block for this turn, or an empty string when the task has no checklist or notes yet."""
    has_notes = bool(str(notes.get("content") or ""))
    if counts.get("total", 0) == 0 and not has_notes:
        return ""
    share = _budget_chars(prompt_budget_tokens, CHECKLIST_BUDGET_SHARE)
    if share is not None and share < CHECKLIST_MIN_CHARS:
        return _compact_section(items, counts, notes, closed=closed)
    limit = CHECKLIST_DEFAULT_CHARS if share is None else min(CHECKLIST_MAX_CHARS, share)
    status = "closed by the user" if closed else _counts_line(counts)
    header = (
        f"CHECKLIST (this task's durable list: {status}). Work open in_progress/pending items and any unacted user decisions, "
        "positively verify quiet items rather than assuming they are done, refocus stale titles when scope shifts, and keep it current with the checklist tool (use checklist list for the rest). "
        "Ids are for tool calls only; name items by title for the user and never write an id."
    )
    ranked = _ranked_open_items(items)
    unacted_items = [item for item in ranked if has_unacted_submitted_decision(item)]
    quiet_items = _quiet_open_items(ranked, recent_task_ids=recent_task_ids, prior_turn_count=prior_turn_count)
    advisories = _advisory_lines(unacted_items, quiet_items)
    advisory_chars = sum(len(line) + 1 for line in advisories)
    item_budget = max(len(header), limit - advisory_chars)
    lines = [header]
    used = len(header)
    shown = 0
    for idx, item in enumerate(ranked):
        line = _item_line(item, TITLE_CLIP_CHARS)
        reserve = _TRUNCATION_RESERVE_CHARS if idx + 1 < len(ranked) else 0
        if used + len(line) + 1 + reserve > item_budget:
            break
        lines.append(line)
        used += len(line) + 1
        shown += 1
    if len(ranked) > shown:
        lines.append(_more_open_items_line(ranked[shown:]))
    lines.extend(advisories)
    notes_text = _notes_line(notes, prompt_budget_tokens)
    return "\n".join([*lines, notes_text] if notes_text else lines)


def _compact_section(items: List[Dict[str, Any]], counts: Dict[str, int], notes: Dict[str, Any], *, closed: bool) -> str:
    """Counts plus the top few items, for windows too small to afford the full block."""
    status = "closed by the user" if closed else _counts_line(counts)
    ranked = _ranked_open_items(items)
    unacted_count = sum(1 for item in ranked if has_unacted_submitted_decision(item))
    decision_note = f", {unacted_count} unacted user decisions" if unacted_count else ""
    lines = [f"CHECKLIST ({status}{decision_note}). Use checklist list for details. Ids are for tool calls; tell the user items by title."]
    for item in ranked[:COMPACT_ITEM_COUNT]:
        lines.append(f"- [{item['status']}] {_clip(item['title'], COMPACT_TITLE_CLIP_CHARS)} (id {short_id(item['id'])})")
    if len(ranked) > COMPACT_ITEM_COUNT:
        lines.append(f"- and {len(ranked) - COMPACT_ITEM_COUNT} more open items; call checklist list.")
    if str(notes.get("content") or ""):
        lines.append("NOTES exist; read them with checklist_notes (action read).")
    text = "\n".join(lines)
    return text if len(text) <= COMPACT_MAX_CHARS else text[: COMPACT_MAX_CHARS - 1].rstrip() + "…"
