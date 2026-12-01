"""Per-turn context the orchestrator reads before it decides what to do."""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from ..intent import VoiceContext
from ..model_budget import VoiceBudget, default_voice_budget
from .prompt import CONTEXT_HEADER


def _focus_line(item: Optional[dict]) -> str:
    if not item:
        return "nothing"
    suffix = f" (task id {item['task_id']})" if item.get("task_id") else ""
    return f"{item['title']}{suffix}"


def _clipped(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "\u2026"


def build_turn_context(context: VoiceContext, now: datetime, budget: Optional[VoiceBudget] = None) -> str:
    """Describe the clock, the focus, recent tasks and anything waiting on the user, in plain text. How many tasks and earlier lines are listed, and how much of each line, follows the model's own budget."""
    sizes = budget or default_voice_budget()
    lines = [CONTEXT_HEADER, f"Local time: {now.strftime('%A %B %d, %Y, %I:%M %p').replace(' 0', ' ')}."]
    if context.about_user:
        lines.append(context.about_user)
    if context.previous_session:
        lines.append(context.previous_session)
    active = context.focus.get("active")
    parked = [item for item in context.focus.get("parked", []) if item]
    lines.append(f"The conversation is currently about: {_focus_line(active)}.")
    if parked:
        lines.append("Set aside earlier: " + "; ".join(_focus_line(item) for item in parked[-3:]) + ".")
    if context.pending_attention:
        waiting = "; ".join(f"{item['title']} (task id {item['task_id']})" for item in context.pending_attention)
        lines.append(f"Waiting for the user's input: {waiting}.")
    if context.commitments:
        watching = "; ".join(f"{item['title']} (task id {item['task_id']})" for item in context.commitments)
        lines.append(f"Basil is already watching these and will tell the user when they finish: {watching}.")
    if context.recent_tasks:
        lines.append("Recent tasks, newest first:")
        for task in context.recent_tasks[: sizes.context_tasks]:
            request = f" - asked: {task.request}" if task.request else ""
            lines.append(f"- {task.title} [{task.status}] (task id {task.task_id}){request}")
    else:
        lines.append("There are no recent tasks.")
    if context.possible_matches:
        lines.append(context.possible_matches)
    if context.depth_hint:
        lines.append(context.depth_hint)
    if context.result_hint:
        lines.append(context.result_hint)
    if context.assistant_speaking:
        lines.append("The user interrupted while you were speaking.")
    exchange = context.recent_exchange[-sizes.exchange_lines :]
    if exchange:
        lines.append("Recent spoken lines:")
        lines.extend(f"- {line['role']}: {_clipped(line['text'], sizes.exchange_line_chars)}" for line in exchange)
    return "\n".join(lines)
