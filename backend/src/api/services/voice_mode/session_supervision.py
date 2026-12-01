"""Session glue for supervising background work: classify each task event, hold it until the person can be interrupted, then speak it."""

from __future__ import annotations

import logging

from .focus import FocusItem
from .speech_queue import PRIORITY_PROACTIVE
from .supervision import Conditions, SupervisionEvent, classify
from .task_directory import task_outcome, task_title

logger = logging.getLogger(__name__)

TERMINAL_STATUSES = frozenset({"completed", "failed", "canceled"})
ATTENTION_TEXT = "{title} needs your input. Tell me what you'd like and I'll pass it along."


class SessionSupervisionMixin:
    def _promised(self, task_id: str) -> bool:
        return task_id in self._state_store.load().commitments

    async def _supervise_terminal(self, task_id: str, status: str) -> None:
        key = (task_id, status)
        if key in self._announced:
            return
        self._announced.add(key)
        task = await self._directory.get(task_id)
        if task is None:
            return
        title = task_title(task)
        # A task the agent's own outcome check scored partial is stored as failed, but it did finish and hand something back, so it is reported as finished with a partial result and never as a failure.
        partial = status == "failed" and task_outcome(task) == "partial"
        if partial and (task_id, "completed") in self._announced:
            return
        kind = "failed" if status == "failed" and not partial else "completed"
        active = self._focus.active
        urgency = classify(
            kind,
            promised=self._promised(task_id),
            focused=active is not None and active.task_id == task_id,
            speaks_completions=self._settings_store.load().speak_task_completions,
        )
        finished = f"{title} finished with a partial result" if partial else f"{title} finished"
        self._activity.note_background(f"{title} didn't complete" if kind == "failed" else finished, kind == "completed")
        if urgency == "silent":
            return
        text = None
        if urgency == "next_pause":
            text = await self._terminal_text(task, title, kind)
        self._supervision_feed.submit(SupervisionEvent(task_id, title, kind, self._clock(), urgency, text))

    async def _terminal_text(self, task, title: str, kind: str) -> str:
        if kind == "failed":
            return f"{title} didn't complete."
        try:
            recap = await self._services.recap_generator.generate(task, None, await self._configured_model())
            return recap.spoken_text or f"{title} has finished."
        except Exception:
            logger.warning("Voice supervision could not summarize task %s", getattr(task, "id", ""), exc_info=True)
            return f"{title} has finished."

    async def _supervise_attention(self, task_id: str) -> None:
        key = (task_id, "attention")
        if key in self._announced:
            return
        self._announced.add(key)
        if not self._settings_store.load().speak_task_completions:
            return
        task = await self._directory.get(task_id)
        if task is None:
            return
        title = task_title(task)
        self._pending_attention[task_id] = title
        self._supervision_feed.submit(SupervisionEvent(task_id, title, "needs_input", self._clock(), "now", ATTENTION_TEXT.format(title=title)))

    def _supervision_conditions(self) -> Conditions:
        return Conditions(
            suspended=self._suspended,
            engaged=self._clock() < self._engaged_until,
            turn_in_flight=self._turns_in_flight > 0,
            speaking=self._queue.is_speaking or self._queue.has_pending,
            quiet_seconds=self._clock() - self._last_user_speech,
        )

    async def _deliver_supervision(self) -> None:
        """Speak whatever the interruption policy now allows. Called once a second."""
        if not self._supervision_feed.pending:
            return
        try:
            deliveries = self._supervision_feed.collect(self._supervision_conditions())
            for delivery in deliveries:
                self._speak(delivery.text, PRIORITY_PROACTIVE)
                finished = [event.task_id for event in delivery.events if event.kind != "needs_input"]
                if finished:
                    self._state_store.clear_commitments(finished)
                only = delivery.events[0] if len(delivery.events) == 1 else None
                if only is not None and only.kind == "completed":
                    self._focus.park()
                    self._focus.set_active(FocusItem("task", only.title, only.task_id))
        except Exception:
            logger.warning("Voice supervision could not deliver an update", exc_info=True)

    async def _orchestrator_watch(self, task_id: str) -> str:
        task = await self._directory.get(task_id)
        if task is None:
            return "unknown"
        if str(getattr(task, "status", "") or "").lower() in TERMINAL_STATUSES:
            return "finished"
        self._state_store.add_commitment(task_id)
        self._watch_titles[task_id] = task_title(task)
        return "watching"

    def _watching_titles(self) -> list[str]:
        """Titles of the tasks Basil has promised to report on, for the panel. No task lookup, so it is cheap to poll."""
        return [self._watch_titles.get(task_id, "An earlier task") for task_id in self._state_store.load().commitments]

    async def _open_commitments(self, recent: list) -> list[dict]:
        """Promises Basil is still keeping, for the model's context and the panel. A promise about a task that is already over is dropped."""
        committed = self._state_store.load().commitments
        if not committed:
            return []
        known = {summary.task_id: summary for summary in recent}
        over = [task_id for task_id in committed if task_id in known and known[task_id].status in TERMINAL_STATUSES and not self._feed_holds(task_id)]
        if over:
            self._state_store.clear_commitments(over)
        return [
            {"task_id": task_id, "title": known[task_id].title if task_id in known else "an earlier task"}
            for task_id in committed
            if task_id not in over
        ]

    def _feed_holds(self, task_id: str) -> bool:
        return any(event.task_id == task_id for event in self._supervision_feed.pending)
