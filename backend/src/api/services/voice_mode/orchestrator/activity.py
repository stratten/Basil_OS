"""What the Voice pane shows about the live session: the phase, the transcript, what Basil did, the open question and approvals waiting on screen. Held in memory for the session only. Every change is also published as a revisioned event, so the pane is pushed updates and never polls."""

from __future__ import annotations

import json
import logging
import re
import time
from collections import deque
from typing import Any, Callable, Deque, Optional

from .. import feed_events
from ..model_budget import ABSOLUTE_MAX_NOTE_CHARS

MAX_TRANSCRIPT_LINES = 40
MAX_ACTIONS = 30
MAX_APPROVALS = 5
MAX_OVERHEARD_LINES = 5
# Why ambient speech was transcribed but not acted on, keyed by the reason the session gives, in words for the person who said it.
OVERHEARD_NOTES = {
    "not_addressed": "Heard, but it didn't sound like a request for Basil",
    "too_short": "Heard, but too short to act on",
    "rate_limited": "Heard, but skipped because there was too much speech to check",
    "no_local_model": "Heard, but Basil has no model to check whether it was meant for it",
    "listening_check_failed": "Heard, but the check on whether it was meant for Basil did not finish",
}
DEFAULT_OVERHEARD_NOTE = "Heard, but not acted on"
MAX_TRACKED_TASK_STATUSES = 200
# A safety bound on one line held in memory and published to the pane, not a limit on an answer: what a turn writes is already bounded by the model's own output budget, and this is far above it.
LINE_LIMIT = ABSOLUTE_MAX_NOTE_CHARS
LABEL_LIMIT = 90
APPROVAL_TTL_SECONDS = 900.0
SILENT_TOOLS = frozenset({"say"})


def _clip(text: str, limit: int) -> str:
    cleaned = " ".join((text or "").split())
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1].rstrip() + "\u2026"


def _clip_text(text: str, limit: int) -> str:
    """Trim a line without flattening it: line breaks and blank lines are kept because the pane renders Markdown, and only runs of spaces and more than one blank line are collapsed."""
    lines = [" ".join(raw.split()) for raw in (text or "").replace("\r\n", "\n").split("\n")]
    cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1].rstrip() + "\u2026"


def describe_tool_call(name: str, args: dict) -> str:
    """A plain sentence for the action log. Never includes ids."""
    if name == "start_agent_task":
        return f"Started an agent: {_clip(str(args.get('task_prompt') or 'your request'), LABEL_LIMIT - 19)}"
    if name == "find_agent_tasks":
        return "Looked up your tasks"
    if name == "manage_agent_tasks":
        count = len(args.get("task_ids") or []) if isinstance(args.get("task_ids"), list) else 1
        verb = {"stop": "Stopped", "archive": "Archived", "unarchive": "Restored"}.get(str(args.get("action")), "Changed")
        return f"{verb} {count} task{'' if count == 1 else 's'}"
    if name == "reply_to_task":
        return "Passed your answer to the agent"
    if name in ("query_unified_history", "look_back"):
        return "Looked back through your history"
    if name == "ask_to_confirm":
        return "Asked you to confirm"
    if name == "app_settings":
        action = str(args.get("action") or "")
        return {"set": "Changed how Basil looks", "undo": "Undid a settings change"}.get(action, "Looked up Basil's settings")
    if name == "watch_task":
        return "Will tell you when the agent finishes"
    if name == "show":
        return f"Opened {str(args.get('surface') or 'a window').replace('_', ' ')}"
    return "Worked on your request"


def _succeeded(record: dict) -> bool:
    if record.get("status") == "error":
        return False
    try:
        parsed = json.loads(str(record.get("result") or ""))
    except ValueError:
        return True
    return not (isinstance(parsed, dict) and (parsed.get("success") is False or parsed.get("asked") is False or parsed.get("spoken") is False))


def _started_task_id(record: dict) -> Optional[str]:
    """The id of the task a start_agent_task call created, read from the result the tool returned."""
    if record.get("name") != "start_agent_task":
        return None
    try:
        parsed = json.loads(str(record.get("result") or ""))
    except ValueError:
        return None
    task_id = parsed.get("agent_task_id") if isinstance(parsed, dict) else None
    return task_id if isinstance(task_id, str) and task_id else None


class SessionActivity:
    def __init__(
        self,
        wall_clock: Callable[[], float] = time.time,
        publish: Optional[Callable[[dict], None]] = None,
        revisions: feed_events.RevisionClock = feed_events.REVISIONS,
    ) -> None:
        self._wall_clock = wall_clock
        self._publish = publish
        self._revisions = revisions
        self._transcript: Deque[dict] = deque(maxlen=MAX_TRANSCRIPT_LINES)
        self._actions: Deque[dict] = deque(maxlen=MAX_ACTIONS)
        self._approvals: dict[str, dict] = {}
        self._task_statuses: dict[str, str] = {}
        self._task_outcomes: dict[str, str] = {}
        self._line_count = 0
        self.revision = revisions.current
        self.phase = "idle"
        self.question: Optional[str] = None
        self.error_pending = False

    def _emit(self, build: Callable[[int], dict]) -> None:
        """Give a change the next revision and publish it. Called after the change has been applied, so a snapshot taken afterward already includes it."""
        self.revision = self._revisions.next()
        if self._publish is not None:
            try:
                self._publish(build(self.revision))
            except Exception:
                logging.getLogger(__name__).warning("Voice activity event could not be published", exc_info=True)

    def set_phase(self, phase: str) -> None:
        if phase == self.phase:
            return
        self.phase = phase
        self._emit(lambda revision: feed_events.phase_event(revision, phase))

    def set_question(self, question: Optional[str]) -> None:
        question = _clip(question, LINE_LIMIT) if question else None
        if question == self.question:
            return
        self.question = question
        self._emit(lambda revision: feed_events.question_event(revision, question))

    def has_working_actions(self) -> bool:
        return any(action["status"] == "working" for action in self._actions)

    def clear_error(self) -> None:
        self.error_pending = False

    def end(self, reason: str) -> None:
        """The session is over. Clients drop the live state."""
        self._emit(lambda revision: feed_events.session_ended_event(revision, reason))

    def heard(self, text: str) -> None:
        self._line("user", text)

    def said(self, text: str, shown: Optional[str] = None) -> None:
        """What Basil said. When it also wrote a fuller answer, the pane shows that, because it is what the spoken sentences were a gist of."""
        self._line("assistant", shown or text)

    def overheard(self, text: str, reason: str) -> None:
        """Ambient speech that was transcribed but not acted on, shown exactly as it was heard with the reason it was passed over, so a person can see how Basil misheard them and say it again more clearly. Only the latest few are kept, so chatter never pushes the real conversation out of the transcript."""
        stale = [line for line in self._transcript if line["role"] == "overheard"]
        for line in stale[: max(0, len(stale) - MAX_OVERHEARD_LINES + 1)]:
            self._transcript.remove(line)
        self._line("overheard", text, OVERHEARD_NOTES.get(reason, DEFAULT_OVERHEARD_NOTE))

    def _line(self, role: str, text: str, note: Optional[str] = None) -> None:
        cleaned = _clip_text(text, LINE_LIMIT)
        if cleaned:
            self._line_count += 1
            line = {"id": f"line-{self._line_count}", "role": role, "text": cleaned, "at": self._wall_clock()}
            if note:
                line["note"] = note
            self._transcript.append(line)
            self._emit(lambda revision: feed_events.line_event(revision, line))

    def _add_action(self, action_id: str, label: str, status: str) -> dict:
        action = {"id": action_id, "label": label, "status": status, "at": self._wall_clock(), "task_id": None, "task_status": None, "task_outcome": None}
        self._actions.append(action)
        self._emit(lambda revision: feed_events.action_event(revision, action, True))
        return action

    def _update_action(self, action: dict, status: str, task_id: Optional[str] = None) -> None:
        action["status"] = status
        if task_id:
            action["task_id"] = task_id
            action["task_status"] = self._task_statuses.get(task_id, "processing")
            action["task_outcome"] = self._task_outcomes.get(task_id)
        self._emit(lambda revision: feed_events.action_event(revision, action, False))

    def set_task_status(self, task_id: str, status: str, outcome: str = "") -> None:
        """The agent task a row follows changed status. The status is kept even before a row knows the task, because the task can change state before the tool call that started it has returned. `outcome` is how the agent's own outcome check scored a finished task, so a partial result is not drawn as a failure."""
        self._task_statuses.pop(task_id, None)
        self._task_statuses[task_id] = status
        self._task_outcomes.pop(task_id, None)
        if outcome:
            self._task_outcomes[task_id] = outcome
        while len(self._task_statuses) > MAX_TRACKED_TASK_STATUSES:
            stale = next(iter(self._task_statuses))
            self._task_statuses.pop(stale)
            self._task_outcomes.pop(stale, None)
        for action in self._actions:
            if action.get("task_id") == task_id and (action.get("task_status") != status or action.get("task_outcome") != (outcome or None)):
                action["task_status"] = status
                action["task_outcome"] = outcome or None
                self._emit(lambda revision, action=action: feed_events.action_event(revision, action, False))

    def tool_event(self, kind: str, record: dict) -> None:
        name = str(record.get("name") or "")
        if name in SILENT_TOOLS:
            return
        call_id = str(record.get("id") or "")
        if kind == "requested":
            self._add_action(call_id, describe_tool_call(name, record.get("args") or {}), "working")
            return
        for action in self._actions:
            if action["id"] == call_id and action["status"] == "working":
                self._update_action(action, "done" if _succeeded(record) else "failed", _started_task_id(record))

    def settle_working_actions(self) -> None:
        """A turn that ended or timed out leaves nothing marked as still working."""
        for action in self._actions:
            if action["status"] == "working":
                self._update_action(action, "failed")

    def note_background(self, label: str, ok: bool) -> None:
        """A task finished or failed while the session ran. It shows in the action log even when it is held back or not spoken."""
        self._add_action(f"background-{self._revisions.current + 1}", _clip(label, LABEL_LIMIT), "done" if ok else "failed")

    def note_error(self, label: str) -> None:
        """A request that could not be carried out. It shows in the action log as a failure that says why."""
        self.error_pending = True
        self._add_action(f"error-{self._revisions.current + 1}", _clip(label, LABEL_LIMIT * 2), "failed")

    def note_approval(self, event: dict) -> None:
        approval_id = str(event.get("approval_id") or "")
        if not approval_id:
            return
        summary = _clip(str(event.get("command") or event.get("reason") or "An agent needs your approval"), LABEL_LIMIT * 2)
        entry = {
            "approval_id": approval_id,
            "summary": summary,
            "reason": _clip(str(event.get("reason") or ""), LABEL_LIMIT * 2),
            "task_id": str(event.get("agent_task_id") or "") or None,
            "at": self._wall_clock(),
        }
        self._approvals[approval_id] = entry
        self._emit(lambda revision: feed_events.approval_event(revision, self._public_approval(entry, None), False))
        while len(self._approvals) > MAX_APPROVALS:
            dropped = self._approvals.pop(next(iter(self._approvals)))
            self._emit(lambda revision: feed_events.approval_event(revision, self._public_approval(dropped, None), True))

    @staticmethod
    def _public_approval(entry: dict, speakable_approval_id: Optional[str]) -> dict:
        return {"approval_id": entry["approval_id"], "summary": entry["summary"], "reason": entry["reason"], "by_voice": entry["approval_id"] == speakable_approval_id}

    def approval_ids(self) -> list[str]:
        return list(self._approvals)

    def retire_approvals(self, resolved_ids: set[str]) -> None:
        now = self._wall_clock()
        for approval_id in list(self._approvals):
            if approval_id in resolved_ids or now - self._approvals[approval_id]["at"] > APPROVAL_TTL_SECONDS:
                gone = self._approvals.pop(approval_id)
                self._emit(lambda revision: feed_events.approval_event(revision, self._public_approval(gone, None), True))

    def snapshot(self, *, thinking: bool, question: Optional[str], speakable_approval_id: Optional[str] = None, watching: Optional[list[str]] = None) -> dict[str, Any]:
        return {
            "revision": self.revision,
            "phase": self.phase,
            "thinking": thinking,
            "watching": [_clip(title, LABEL_LIMIT) for title in (watching or [])],
            "transcript": [dict(line) for line in self._transcript],
            "actions": [dict(action) for action in self._actions],
            "question": question,
            "approvals": [self._public_approval(entry, speakable_approval_id) for entry in self._approvals.values()],
        }
