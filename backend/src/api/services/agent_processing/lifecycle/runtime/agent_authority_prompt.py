"""What the user has already told the agent on this chain, handed to a turn the user did not start.

A turn that a schedule or the agent itself started arrives with no message from the user, so the agent cannot tell which steps the user has already authorized and ends the turn by asking. This block is assembled from facts the agent cannot write for itself: the user's own messages and the decisions the user submitted. It is rebuilt every turn, stored nowhere, and kept out of the work ledger, which records what happened and never what was allowed.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import (
    answer_summary,
    submitted_decision,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection

from .agent_checklist_decision_messages import DECISIONS_MESSAGE_INTRO
from .agent_checklist_service import AgentChecklistService

logger = logging.getLogger(__name__)

# Turns that a schedule or the agent started carry no new message from the user. A turn the user started, or a conversation turn, carries the user's message itself.
AGENT_STARTED_ORIGIN_TYPES = ("scheduled_follow_up", "agent_follow_up", "agent_split", "scheduled_task")
CHARS_PER_TOKEN = 3
AUTHORITY_BUDGET_SHARE = 0.015
DEFAULT_CHARS = 1500
MIN_FULL_CHARS = 700
MAX_CHARS = 3000
MAX_INSTRUCTIONS = 2
MAX_DECISIONS = 3
INSTRUCTION_CLIP_CHARS = 500
COMPACT_INSTRUCTION_CLIP_CHARS = 200
FIELD_CLIP_CHARS = 110
MIN_INSTRUCTION_CLIP_CHARS = 80
_ELLIPSIS = "\u2026"

FULL_HEADER = (
    "AUTHORITY (what the user has already told you on this chain; a schedule or you started this turn, so no new message came with it). "
    "Steps this covers, including the next step after new facts turn up and including production or outbound steps the user asked for, are yours to take without asking again. "
    "A No, or an instruction to wait or stop, binds you. "
    "Steps beyond what it covers still need the user. "
    "Your own earlier notes about caution, including the text of a scheduled check, never outrank the user's words below."
)
COMPACT_HEADER = "AUTHORITY (the user's latest words on this chain; this turn started without a new message from them): steps this covers, production or outbound ones the user asked for included, are yours to take; a No or a stop binds you; anything beyond it still needs the user; your own earlier cautionary notes never outrank these words."


def _clip(value: Any, limit: int) -> str:
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[: max(limit - 1, 0)].rstrip() + _ELLIPSIS


def _when(value: Any) -> str:
    text = str(value or "").strip()[:16].replace("T", " ")
    return f"{text} UTC" if text else "time unknown"


def _allowed_chars(prompt_budget_tokens: Optional[int]) -> int:
    if not prompt_budget_tokens:
        return DEFAULT_CHARS
    return min(int(prompt_budget_tokens * CHARS_PER_TOKEN * AUTHORITY_BUDGET_SHARE), MAX_CHARS)


def build_authority_section(
    instructions: List[Dict[str, Any]],
    decisions: List[Dict[str, Any]],
    *,
    prompt_budget_tokens: Optional[int] = None,
) -> str:
    """The block, or an empty string when the user has said nothing to carry forward.

    instructions are the user's own messages, newest first, each with sequence, created_at and text. decisions are submitted answers, newest first, each with prompt, answer and submitted_at. A small budget keeps only the latest instruction, shortened.
    """
    if not instructions and not decisions:
        return ""
    allowed = _allowed_chars(prompt_budget_tokens)
    compact = allowed < MIN_FULL_CHARS
    header = COMPACT_HEADER if compact else FULL_HEADER
    lines = [header]
    used = len(header)
    if instructions:
        latest = instructions[0]
        room = allowed - used - 60
        limit = COMPACT_INSTRUCTION_CLIP_CHARS if compact else max(MIN_INSTRUCTION_CLIP_CHARS, min(INSTRUCTION_CLIP_CHARS, room))
        line = f"- You were told (turn {latest['sequence']}, {_when(latest['created_at'])}): \"{_clip(latest['text'], limit)}\""
        lines.append(line)
        used += len(line) + 1
    if compact:
        return "\n" + "\n".join(lines)
    extras = [
        f"- The user answered \"{_clip(decision['prompt'], FIELD_CLIP_CHARS)}\": {_clip(decision['answer'], FIELD_CLIP_CHARS)} ({_when(decision['submitted_at'])})"
        for decision in decisions[:MAX_DECISIONS]
    ]
    for older in instructions[1:MAX_INSTRUCTIONS]:
        extras.append(f"- Earlier you were told (turn {older['sequence']}, {_when(older['created_at'])}): \"{_clip(older['text'], FIELD_CLIP_CHARS * 2)}\"")
    for line in extras:
        if used + len(line) + 1 > allowed:
            break
        lines.append(line)
        used += len(line) + 1
    return "\n" + "\n".join(lines)


def _read_user_turns(db_path: str, root_task_id: str, limit: int) -> List[Dict[str, Any]]:
    """The user's own messages on a chain, newest first. Turns that a schedule or the agent started, and the message that only delivers submitted decisions, are not the user's instructions."""
    with get_sync_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT sequence, created_at, text FROM (
                SELECT chain_sequence_number AS sequence, created_at,
                       COALESCE(NULLIF(TRIM(original_prompt), ''), transcribed_prompt, '') AS text, rowid AS position
                FROM agent_tasks
                WHERE (id = ? OR root_task_id = ?) AND origin_type IS NULL
            ) WHERE TRIM(text) <> '' AND text NOT LIKE ?
            ORDER BY sequence DESC, position DESC LIMIT ?
            """,
            (root_task_id, root_task_id, DECISIONS_MESSAGE_INTRO + "%", limit),
        ).fetchall()
    return [{"sequence": int(row["sequence"] or 0), "created_at": str(row["created_at"] or ""), "text": str(row["text"])} for row in rows]


def decisions_from_items(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Submitted answers to each item's current proposal, newest first. An answer the agent has already acted on is still what the user said."""
    decisions: List[Dict[str, Any]] = []
    for item in items:
        decision = submitted_decision(item)
        proposal = item.get("proposal")
        if decision and isinstance(proposal, dict):
            decisions.append(
                {
                    "prompt": str(proposal.get("prompt") or ""),
                    "answer": answer_summary(decision.get("answer") or {}),
                    "submitted_at": str(decision.get("submitted_at") or ""),
                }
            )
    decisions.sort(key=lambda decision: decision["submitted_at"], reverse=True)
    return decisions


async def authority_section(knowledge_service: Any, context: Optional[Dict[str, Any]], *, prompt_budget_tokens: Optional[int]) -> str:
    """The block for this turn. Only a turn that a schedule or the agent started gets one, and any failure yields none, because a prompt must never fail on its own bookkeeping."""
    if not context or context.get("origin_type") not in AGENT_STARTED_ORIGIN_TYPES:
        return ""
    root_task_id = context.get("root_task_id") or context.get("agent_task_id")
    if not root_task_id:
        return ""
    try:
        checklist = AgentChecklistService(knowledge_service)
        instructions = await asyncio.to_thread(
            _read_user_turns, knowledge_service.agent_checklist_repository.db_path, str(root_task_id), MAX_INSTRUCTIONS
        )
        session = await checklist.session_for_context(context, create=False)
        items = (await checklist.snapshot(session["id"]))["items"] if session else []
        return build_authority_section(instructions, decisions_from_items(items), prompt_budget_tokens=prompt_budget_tokens)
    except Exception:
        logger.warning("Could not build the authority block", exc_info=True)
        return ""
