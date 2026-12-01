"""What the voice session does besides the orchestrator's turns: model loading, speech, the instant spoken verbs, the listening check, and approval and task-event callbacks."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Awaitable, Callable, Optional

from .model_budget import voice_budget
from .model_access import resolve_configured_model, resolve_local_model, resolve_selected_model
from .session_support import ENDING_TEXT, NOTHING_PARKED_TEXT, PARKED_TEXT, PAUSED_TEXT, ListeningCheckUnavailable, bounded
from .speech_queue import PRIORITY_PROACTIVE, PRIORITY_REPLY
from .task_directory import task_outcome

logger = logging.getLogger(__name__)

STAGE_MODEL_SECONDS = 20.0
# How long the session waits beyond the classifier's own time limit for the whole check to come back, so the check itself is what ends a slow call and this only catches one that hangs.
CLASSIFY_GUARD_SECONDS = 10.0
MODEL_CACHE_SECONDS = 120.0
MODEL_MISS_CACHE_SECONDS = 10.0
PAUSE_SECONDS = 600.0
APPROVAL_REASON_LIMIT = 140
CLOSE_AFTER_SPEECH_TIMEOUT_SECONDS = 15.0
LISTENING_PROBLEM_LABELS = {
    "no_local_model": "Basil has no model to check whether what it hears is meant for it, so it is ignoring ambient speech. Choose a listening model in the Voice Mode settings.",
    "listening_check_failed": "Basil could not tell whether what it just heard was meant for it, so it ignored it. If this keeps happening, check the listening model in the Voice Mode settings.",
}


def _classify_seconds(model: Any) -> float:
    """The most the listening check is given: the model's own call time plus a guard."""
    return voice_budget(model).call_seconds + CLASSIFY_GUARD_SECONDS


class SessionActionsMixin:
    # ------------------------------------------------------------------ models

    async def _cached_model(self, key: str, loader: Callable[[], Awaitable[Any]]) -> Any:
        now = self._clock()
        cached = self._model_cache.get(key)
        if cached is not None and now < cached[0]:
            return cached[1]
        pending = self._model_loads.get(key)
        if pending is not None:
            return await asyncio.shield(pending)
        pending = asyncio.ensure_future(self._load_model(key, loader))
        self._model_loads[key] = pending
        pending.add_done_callback(lambda finished, key=key: self._model_loads.pop(key, None))
        return await asyncio.shield(pending)

    async def _load_model(self, key: str, loader: Callable[[], Awaitable[Any]]) -> Any:
        """Load once and cache. Callers that arrive while a load is running, such as the start-up warm-up and the first utterance, share it instead of loading the model twice."""
        try:
            model = await loader()
        except Exception:
            logger.warning("Voice Mode could not resolve the %s model", key, exc_info=True)
            model = None
        ttl = MODEL_CACHE_SECONDS if model is not None else MODEL_MISS_CACHE_SECONDS
        self._model_cache[key] = (self._clock() + ttl, model)
        return model

    async def _configured_model(self) -> Any:
        return await self._cached_model("configured", lambda: resolve_configured_model(self._model_usage))

    async def _local_model(self) -> Any:
        return await self._cached_model("local", lambda: resolve_local_model(self._model_usage))

    async def _selected_model(self, role_setting: str) -> Any:
        """The model the person chose for a role (listening_model or orchestrator_model), or None for Automatic. A choice that cannot be loaded also returns None, so the role falls back to its Automatic behavior, which prefers a model on this Mac, and never to a provider the person did not pick."""
        model_id = getattr(self._settings_store.load(), role_setting, "").strip()
        if not model_id:
            return None
        return await self._cached_model(f"selected:{model_id}", lambda: resolve_selected_model(self._model_usage, model_id))

    async def _listening_model(self) -> Any:
        """The model for the listening check on ambient speech. Automatic is a model on this Mac."""
        return (await self._selected_model("listening_model")) or (await self._local_model())

    def _note_listening_problem(self, reason: str) -> None:
        """Show once, in the pane, that the listening check could not be made, and again only if the reason changes or a check has worked in between. Nothing is spoken, because ambient speech is by definition not a conversation Basil was invited into."""
        if self._listening_problem == reason:
            return
        self._listening_problem = reason
        self._activity.note_error(LISTENING_PROBLEM_LABELS[reason])

    async def _listening_check(self, text: str, *, assistant_speaking: bool) -> bool:
        """Whether ambient speech is meant for Basil. Raises ListeningCheckUnavailable when there is no model to ask or the check could not be made, so the speech is dropped for a stated reason and never silently. Every stage is bounded so one stuck call cannot hold up the segments queued behind it."""
        started = self._clock()
        self._stage = "checking"
        self._refresh_phase()
        completed, model = await bounded(self._listening_model(), STAGE_MODEL_SECONDS, "the listening model")
        if not completed or model is None:
            raise ListeningCheckUnavailable("no_local_model")
        logger.info("Voice Mode checking %d characters with %s after %.1f seconds", len(text), type(model).__name__, self._clock() - started)
        completed, addressed = await bounded(
            self._services.classifier.is_addressed(text, model, assistant_speaking=assistant_speaking, recent_exchange=list(self._recent)),
            _classify_seconds(model),
            "the listening check",
        )
        if not completed or addressed is None:
            raise ListeningCheckUnavailable("listening_check_failed")
        logger.info("Voice Mode listening check: addressed=%s", addressed)
        return addressed

    # ------------------------------------------------------------------ speech

    def _speak(self, text: str, priority: int = PRIORITY_REPLY, shown: Optional[str] = None) -> None:
        """Say `text` out loud. `shown` is the fuller written answer the pane displays in its place; only the spoken part is remembered as what Basil said."""
        if not text.strip():
            return
        self._recent.append({"role": "assistant", "text": text.strip()})
        self._activity.said(text, shown)
        self._queue.enqueue(text, priority=priority)
        self._refresh_state()

    def _note_user_line(self, text: str) -> None:
        self._recent.append({"role": "user", "text": text.strip()})
        self._activity.heard(text)

    async def panel_snapshot(self) -> dict:
        """What the Voice panel shows about this live session. Approvals the stored record says are no longer pending are dropped first."""
        resolved = set()
        for approval_id in self._activity.approval_ids():
            status = await self._directory.approval_status(approval_id)
            if status is not None and status != "pending":
                resolved.add(approval_id)
        self._activity.retire_approvals(resolved)
        ledger = self._orchestrator_ledger
        pending = ledger.pending if ledger is not None else None
        listening = self._voice_approval
        speakable = listening.approval_id if listening is not None and self._clock() <= listening.expires_at else None
        return self._activity.snapshot(
            thinking=self._turns_in_flight > 0,
            question=pending.question if pending is not None else None,
            speakable_approval_id=speakable,
            watching=self._watching_titles(),
        )

    # ------------------------------------------------------------------ spoken verbs

    async def _execute_verb(self, verb: str) -> None:
        if verb == "stop_speaking":
            await self._interrupt_speech()
        elif verb == "pause_listening":
            self._ambient_paused_until = self._clock() + PAUSE_SECONDS
            self._speak(PAUSED_TEXT)
        elif verb == "end_session":
            self._speak(ENDING_TEXT)
            self._spawn(self._close_after_speech("user_request"))
        elif verb == "park_focus":
            parked = self._focus.park()
            await self._interrupt_speech()
            self._speak(PARKED_TEXT if parked is not None else NOTHING_PARKED_TEXT)

    async def _close_after_speech(self, reason: str) -> None:
        deadline = self._clock() + CLOSE_AFTER_SPEECH_TIMEOUT_SECONDS
        while self._queue.has_pending and self._clock() < deadline:
            await asyncio.sleep(0.2)
        self._request_close(reason)

    # ------------------------------------------------------------------ broadcast events

    async def _on_broadcast_event(self, event: dict) -> None:
        """The session listens to the shared event bus for an agent asking for approval, and for the steps and thinking of agents Basil started, which it narrates while they work."""
        self._note_progress(event)
        if event.get("event_type") == "execution_approval_request":
            self._activity.note_approval(event)
            await self._announce_approval(event)

    # ------------------------------------------------------------------ task observer callbacks

    async def _on_task_status(self, task_id: str, status: str) -> None:
        outcome = ""
        if status == "failed":
            task = await self._directory.get(task_id)
            outcome = task_outcome(task) if task is not None else ""
        self._activity.set_task_status(task_id, status, outcome)
        self._progress_task_status(task_id, status)

    async def _on_terminal(self, task_id: str, status: str) -> None:
        await self._supervise_terminal(task_id, status)

    async def _on_attention(self, task_id: str) -> None:
        await self._supervise_attention(task_id)

    async def _on_attention_cleared(self, task_id: str) -> None:
        self._pending_attention.pop(task_id, None)
        self._announced.discard((task_id, "attention"))
        self._supervision_feed.forget_task(task_id, "needs_input")

    async def _announce_approval(self, event: dict) -> None:
        if not self._settings_store.load().announce_approvals:
            return
        approval_id = str(event.get("approval_id") or "")
        if not approval_id or approval_id in self._approvals_announced:
            return
        self._approvals_announced.add(approval_id)
        self._last_approval_at = self._clock()
        if await self._offer_voice_approval(event):
            return
        reason = str(event.get("reason") or "").strip()[:APPROVAL_REASON_LIMIT]
        suffix = f" {reason}" if reason else ""
        self._speak(f"Basil needs your approval on screen.{suffix}", PRIORITY_PROACTIVE)
