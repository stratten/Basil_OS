"""Notices that the user is asking about a task that has just finished, so the orchestrator is reminded in its context to read the result before describing it and to ask where and how to save it. Like the depth cue, it adds a hint for the model to weigh and decides nothing itself."""

from __future__ import annotations

import re
from typing import Optional

from ..task_directory import TERMINAL_STATUSES

_READ_CUES = re.compile(
    r"\b(highlights?|key (points?|takeaways?)|main points?|the gist|the rundown|what did it (find|say|produce|come up with)|what does it say|"
    r"read (it|that|the (report|result|summary))( out| to me| back)?|go through it|walk me through|summari[sz]e (it|that))\b",
    re.IGNORECASE,
)
_KEEP_CUES = re.compile(r"\b(save|store|export|convert|turn (it|that) into|put (it|that) (in|on)|send (it|that)|email (it|that)|print)\b", re.IGNORECASE)

READ_HINT = (
    "The user is asking what the finished task produced. Call find_agent_tasks with read_task_id set to that task's id before you say anything about it, "
    "then say the gist and put the rest in details. Never describe a result you have not read."
)
KEEP_HINT = (
    "The user wants something done with the finished task's result. Saving needs a place and a format. If they have not said both, do not start a task yet: "
    "ask them with say where to put it and in what format. Otherwise call start_agent_task with a task_prompt that names the task by its title and id."
)


def finished_focus_task(focus: dict, recent_tasks: list) -> Optional[str]:
    """The id of the task the conversation is about when that task has ended, or None."""
    active = focus.get("active") if isinstance(focus, dict) else None
    task_id = active.get("task_id") if isinstance(active, dict) else None
    if not task_id:
        return None
    return task_id if any(task.task_id == task_id and task.status in TERMINAL_STATUSES for task in recent_tasks) else None


def result_hint(utterance: str, focus: dict, recent_tasks: list) -> str:
    """The hint for this utterance, or an empty string when the conversation is not about a finished task or the user is not asking about its result."""
    if finished_focus_task(focus, recent_tasks) is None:
        return ""
    text = utterance or ""
    if _KEEP_CUES.search(text):
        return KEEP_HINT
    if _READ_CUES.search(text):
        return READ_HINT
    return ""
