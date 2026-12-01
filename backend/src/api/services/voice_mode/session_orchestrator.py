"""Session glue for the voice orchestrator: model choice, tool hooks, turn execution and spoken confirmations."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Any, Optional

from .focus import FocusItem
from .model_budget import voice_budget
from .orchestrator.context import build_turn_context
from .orchestrator.ledger import ConfirmationLedger
from .orchestrator.runtime import VoiceOrchestrator
from .orchestrator.tools import ToolHooks
from .orchestrator.verbs import spoken_verb
from .session_support import GENERIC_ERROR_TEXT, bounded, confirmation_answer

logger = logging.getLogger(__name__)

ORCHESTRATOR_TURN_SECONDS = 120.0
ORCHESTRATOR_CONTEXT_SECONDS = 10.0
FOCUS_TITLE_LIMIT = 60
STARTED_TEXT = "Okay, I've started that."
NO_RESULT_TEXT = "Sorry, I didn't get anywhere with that. Could you say it another way?"
NO_MODEL_TEXT = "Sorry, I couldn't load a model to work on that. You can choose one in the Voice Mode settings."
NO_MODEL_LABEL = "Basil could not load a model for Voice Mode, so it did not act on what you said. Choose a model in the Voice Mode settings."
TURN_FAILED_LABEL = "Basil could not finish that request. Try saying it again."


def silent_turn_text(turn: Any) -> Optional[str]:
    """What to say when a turn ended without the model speaking. None when the user already heard something or was asked a question."""
    if turn.said or turn.awaiting_confirmation:
        return None
    if turn.started_task_ids:
        return STARTED_TEXT
    return "Okay." if turn.actions else NO_RESULT_TEXT


class SessionOrchestratorMixin:
    def _orchestrator_instance(self) -> VoiceOrchestrator:
        if self._orchestrator is None:
            self._orchestrator_ledger = ConfirmationLedger(self._clock)
            self._orchestrator = VoiceOrchestrator(
                ToolHooks(
                    speak=self._speak,
                    ledger=self._orchestrator_ledger,
                    submission_service=self._orchestrator_submission_service,
                    on_task_started=self._orchestrator_task_started,
                    waiting_task_ids=lambda: set(self._pending_attention),
                    answer_task=self._orchestrator_answer_task,
                    on_tool_event=self._on_tool_event,
                    speech_pending=lambda: self._queue.has_pending,
                    task_exists=self._orchestrator_task_exists,
                    watch_task=self._orchestrator_watch,
                )
            )
        return self._orchestrator

    def _orchestrator_submission_service(self) -> Any:
        from api.dependencies import get_agent_task_submission_service

        return get_agent_task_submission_service(websocket=self._websocket)

    async def _orchestrator_task_started(self, task_id: str, prompt: str) -> None:
        title = " ".join(prompt.split())[:FOCUS_TITLE_LIMIT] or "your request"
        self._state_store.add_commitment(task_id)
        self._watch_titles[task_id] = title
        self._record_session_task(task_id, title)
        active = self._focus.active
        if active is not None and active.kind == "task" and active.task_id != task_id:
            self._focus.park()
        self._focus.set_active(FocusItem("task", title, task_id))

    async def _orchestrator_task_exists(self, task_id: str) -> bool:
        return await self._directory.get(task_id) is not None

    async def _orchestrator_answer_task(self, task_id: str, answer: str) -> bool:
        try:
            result = await self._orchestrator_submission_service().add_clarification(agent_task_id=task_id, clarification_text=answer)
        except Exception:
            logger.warning("Voice orchestrator could not pass an answer to task %s", task_id, exc_info=True)
            return False
        if isinstance(result, dict) and result.get("success") is False:
            return False
        self._pending_attention.pop(task_id, None)
        return True

    async def _orchestrator_model(self) -> Any:
        """The reasoning model that runs the orchestrator's tool calls, lookups and replies: the one the person chose for this role, which may be a provider model, otherwise a model on this Mac. It is independent of the listening choice, so a local model can decide the speech is meant for Basil while a provider model does the work. None means no model could be loaded, and the caller reports that instead of acting. A choice that cannot be loaded falls back to the local model, never the other way around. Choosing a model is the user's consent to send it what an agent task would send it, so the profile and last-session note go to it too."""
        selected = await self._selected_model("orchestrator_model")
        if selected is not None:
            return selected
        if self._settings_store.load().orchestrator_model:
            logger.warning("Voice orchestrator could not load the chosen model; using the local model for this utterance")
        return await self._local_model()

    def _report_failure(self, label: str, spoken: str) -> None:
        """Show a failure in the pane and say it aloud. A failed request is never redirected anywhere else."""
        self._activity.note_error(label)
        self._speak(spoken)

    async def _handle_addressed(self, text: str) -> None:
        """Handle one utterance known to be meant for Basil. The instant verbs run without a model. Everything else goes to the orchestrator, and if no model can be loaded that is shown and spoken."""
        await self._send_json({"type": "heard", "text": text})
        self._note_user_line(text)
        self._extend_engagement()
        verb = spoken_verb(text)
        if verb is not None:
            await self._execute_verb(verb)
            return
        completed, model = await bounded(self._orchestrator_model(), 20.0, "the orchestrator model")
        if not completed or model is None:
            logger.warning("Voice orchestrator has no model to run this utterance")
            self._report_failure(NO_MODEL_LABEL, NO_MODEL_TEXT)
            return
        combined = text
        extended = self._extendable_turn()
        if extended is not None:
            earlier_text, earlier_task = extended
            earlier_task.cancel()
            combined = f"{earlier_text} {text}"
            logger.info("Voice Mode merged a follow-on fragment into the request still being worked on")
        self._stage = "starting"
        self._open_turn = (combined, self._spawn(self._run_orchestrator(combined, model)))

    def _extendable_turn(self) -> Optional[tuple[str, asyncio.Task]]:
        """The request still being worked on when more speech arrives, if redoing it with the new words loses nothing. Spoken questions are often said in pieces with a pause between them, and the first piece must not be answered on its own. A turn that has already spoken, started work, asked a question or changed anything is final, and the new speech is a separate follow-up."""
        open_turn = self._open_turn
        if open_turn is None or open_turn[1].done():
            return None
        current = self._orchestrator.current_turn if self._orchestrator is not None else None
        if current is not None and current.has_side_effects():
            return None
        return open_turn

    def _on_tool_event(self, kind: str, record: dict) -> None:
        """A tool call started or finished: record it for the pane, then show a question it raised and the phase it implies."""
        self._activity.tool_event(kind, record)
        self._sync_question()
        self._refresh_phase()

    def _sync_question(self) -> None:
        """Publish the orchestrator's open question when it has appeared, been answered or expired."""
        ledger = self._orchestrator_ledger
        pending = ledger.pending if ledger is not None else None
        self._activity.set_question(pending.question if pending is not None else None)

    async def _run_orchestrator(self, text: str, model: Any, note: str = "") -> None:
        self._turns_in_flight += 1
        self._stage = None
        self._refresh_state()
        try:
            budget = voice_budget(model)
            completed, context = await bounded(
                self._build_context(engaged=True, assistant_speaking=False, task_limit=budget.context_tasks), ORCHESTRATOR_CONTEXT_SECONDS, "the task context"
            )
            if completed and context is not None:
                await self._enrich_context(context, text)
            context_text = build_turn_context(context, datetime.now().astimezone(), budget) if completed and context is not None else ""
            if note:
                context_text = f"{context_text}\n{note}".strip()
            completed, turn = await bounded(self._orchestrator_instance().run_turn(text, context_text, model), ORCHESTRATOR_TURN_SECONDS, "the orchestrator")
            if not completed or turn is None:
                self._report_failure(TURN_FAILED_LABEL, GENERIC_ERROR_TEXT)
            elif (fallback := silent_turn_text(turn)) is not None:
                self._speak(fallback)
        except Exception:
            logger.warning("Voice orchestrator turn failed", exc_info=True)
            self._report_failure(TURN_FAILED_LABEL, GENERIC_ERROR_TEXT)
        finally:
            self._activity.settle_working_actions()
            self._turns_in_flight -= 1
            self._sync_question()
            self._refresh_state()

    async def _handle_orchestrator_confirmation(self, text: str) -> bool:
        """Apply a spoken yes or no to a question the orchestrator asked. Returns True when the utterance was that answer."""
        orchestrator = self._orchestrator
        ledger = self._orchestrator_ledger
        if orchestrator is None or ledger is None or ledger.pending is None:
            return False
        answer = confirmation_answer(text)
        request = ledger.resolve(bool(answer))
        self._sync_question()
        if request is None:
            return False
        if answer is None:
            orchestrator.note_system_event(f"The user did not answer your question, so treat it as dropped: {request.question}")
            return False
        self._extend_engagement()
        if not answer:
            orchestrator.note_system_event(f"The user answered no to your question: {request.question}")
            self._speak("Okay.")
            return True
        completed, model = await bounded(self._orchestrator_model(), 20.0, "the orchestrator model")
        if not completed or model is None:
            self._report_failure(NO_MODEL_LABEL, NO_MODEL_TEXT)
            return True
        note = f"The user just answered yes to your question: {request.question} Carry it out now."
        self._stage = "starting"
        self._spawn(self._run_orchestrator("Yes.", model, note))
        return True
