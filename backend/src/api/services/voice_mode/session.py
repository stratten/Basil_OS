"""One Voice Mode session: a client microphone stream gated into addressed utterances and answered through Conversation."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Optional

import numpy as np

from .enrollment import EnrollmentCollector
from .event_tap import VoiceEventTap
from .feed_events import FeedBroadcaster
from .focus import FocusState
from .intent import MIN_AMBIENT_WORDS, VoiceContext
from .model_access import local_reasoning_installed
from .model_budget import CEILING_EXCHANGE_LINES, FLOOR_CONTEXT_TASKS
from .pack_installer import pack_is_installed
from .services import VoiceServices, release_voice_services
from .session_actions import SessionActionsMixin
from .session_admission import RESCUABLE_GATES, SessionAdmissionMixin
from .orchestrator.activity import SessionActivity
from .session_approvals import SessionApprovalMixin
from .session_continuity import SessionContinuityMixin
from .session_orchestrator import SessionOrchestratorMixin
from .session_progress import SessionProgressMixin, TaskProgress
from .session_supervision import SessionSupervisionMixin
from .supervision import SupervisionFeed
from .session_support import (
    APPROVAL_REFUSAL_TEXT,
    ListeningCheckUnavailable,
    bounded,
    is_approval_attempt,
    is_stop_command,
    shadow_record,
)
from .settings_store import VoiceSettings, VoiceSettingsStore, VoiceStateStore
from .shadow_log import ShadowLog
from .speaker_gate import decide
from .speech_queue import SpeechQueue
from .speech_segmenter import SpeechSegment, SpeechSegmenter
from .task_directory import TaskDirectory
from .task_observer import TaskObserver
from .voice_approval import PendingVoiceApproval
from .utterance_text import SpokenTextMemory, contains_wake_phrase, strip_wake_phrase
from .wake_listener import WakeListener

logger = logging.getLogger(__name__)

PROTOCOL_VERSION = 1
HELLO_TIMEOUT_SECONDS = 5.0
SEGMENT_QUEUE_MAX = 8
TRANSCRIBE_TIMEOUT_SECONDS = 45.0
PLAYBACK_TAIL_SECONDS = 1.2
WAKE_MATCH_MARGIN_SECONDS = 0.5
WAKE_MARK_RETENTION_SECONDS = 60.0
TICK_SECONDS = 1.0
AMBIENT_MAX_CLASSIFICATIONS_PER_MINUTE = 6
APPROVAL_CONTEXT_SECONDS = 120.0
OUTPUT_ROUTES = ("headphones", "speaker", "unknown")
CLOSE_PRECONDITION = 4400
CLOSE_HELLO_TIMEOUT = 4408
CLOSE_INTERNAL = 4500


@dataclass
class PendingSegment:
    segment: SpeechSegment
    cued: bool
    during_playback: bool


class VoiceSession(SessionAdmissionMixin, SessionActionsMixin, SessionOrchestratorMixin, SessionApprovalMixin, SessionSupervisionMixin, SessionProgressMixin, SessionContinuityMixin):
    def __init__(
        self,
        websocket: Any,
        *,
        mode: str,
        services: VoiceServices,
        settings_store: VoiceSettingsStore,
        state_store: VoiceStateStore,
        shadow_log: ShadowLog,
        knowledge_service: Any,
        model_usage_service: Any,
        wake_word_service: Any,
        clock=time.monotonic,
    ) -> None:
        self._websocket = websocket
        self._mode = mode
        self._services = services
        self._settings_store = settings_store
        self._state_store = state_store
        self._shadow_log = shadow_log
        self._knowledge = knowledge_service
        self._model_usage = model_usage_service
        self._wake_service = wake_word_service
        self._clock = clock

        self._segmenter = SpeechSegmenter()
        self._wake: Optional[WakeListener] = WakeListener() if mode == "session" else None
        self._memory = SpokenTextMemory()
        self._collector = EnrollmentCollector()
        self._directory = TaskDirectory(knowledge_service)
        self._tap = VoiceEventTap(self._on_broadcast_event)
        self._observer = TaskObserver(
            knowledge_service,
            self._directory,
            on_terminal=self._on_terminal,
            on_attention=self._on_attention,
            on_attention_cleared=self._on_attention_cleared,
            on_status=self._on_task_status,
        )
        self._queue = SpeechQueue(
            synthesize=services.tts.synthesize_pcm16,
            send_json=self._send_json,
            send_bytes=self._send_bytes,
            voice_and_rate=self._voice_and_rate,
            remember=self._memory.remember,
            user_quiet_seconds=lambda: self._clock() - self._last_user_speech,
            clock=clock,
        )
        self._focus = FocusState()

        self._recent: deque[dict] = deque(maxlen=CEILING_EXCHANGE_LINES)
        self._pending_attention: dict[str, str] = {}
        self._orchestrator: Optional[Any] = None
        self._orchestrator_ledger: Optional[Any] = None
        self._feed = FeedBroadcaster()
        self._activity = SessionActivity(publish=self._feed.publish)
        self._hearing = False
        self._stage: Optional[str] = None
        self._supervision_feed = SupervisionFeed(self._clock)
        self._watch_titles: dict[str, str] = {}
        self._session_tasks: list[tuple[str, str]] = []
        self._about_user: Optional[str] = None
        self._digest_loaded = False
        self._loaded_digest: Optional[Any] = None
        self._digest_turns = 0
        self._voice_approval: Optional[PendingVoiceApproval] = None
        self._announced: set[tuple[str, str]] = set()
        self._progress: dict[str, TaskProgress] = {}
        self._progress_finished: set[str] = set()
        self._progress_busy = False
        self._approvals_announced: set[str] = set()
        self._last_approval_at = float("-inf")
        self._model_cache: dict[str, tuple[float, Any]] = {}
        self._model_loads: dict[str, "asyncio.Future[Any]"] = {}
        self._ambient_paused_until = 0.0
        self._ambient_calls: deque[float] = deque()
        self._turns_in_flight = 0
        # The reason the listening check last could not be made, while it still cannot, so the pane says so once rather than for every sentence.
        self._listening_problem: Optional[str] = None
        # The request most recently handed to the orchestrator and its task, kept so a follow-on fragment can be merged into it.
        self._open_turn: Optional[tuple[str, asyncio.Task]] = None

        self._segments: asyncio.Queue[PendingSegment] = asyncio.Queue(maxsize=SEGMENT_QUEUE_MAX)
        self._wake_marks: deque[float] = deque()
        self._background: set[asyncio.Task] = set()
        self._send_lock = asyncio.Lock()
        self._close_event = asyncio.Event()
        self._close_reason: Optional[str] = None
        self._closing = False
        self._shut_down = False
        self._suspended = False
        self._state: Optional[str] = None
        self._output_route = "unknown"
        self._engaged_until = 0.0
        # In wake-word mode, "Hey Basil" said on its own opens the way for the one request that follows, and nothing else does.
        self._wake_only_until = 0.0
        self._last_user_speech = float("-inf")
        self._playback_ended_at = float("-inf")
        self._dropped_frames = 0
        self._started = False

    # ------------------------------------------------------------------ plumbing

    def _voice_and_rate(self) -> tuple[str, float]:
        settings = self._settings_store.load()
        return settings.voice, settings.speech_rate

    async def _send_json(self, payload: dict) -> None:
        async with self._send_lock:
            try:
                await self._websocket.send_json(payload)
            except Exception:
                self._request_close("send_failed")

    async def _send_bytes(self, data: bytes) -> None:
        async with self._send_lock:
            try:
                await self._websocket.send_bytes(data)
            except Exception:
                self._request_close("send_failed")

    async def _send_error(self, code: str, message: str) -> None:
        await self._send_json({"type": "error", "code": code, "message": message})

    def _spawn(self, coroutine) -> asyncio.Task:
        task = asyncio.get_running_loop().create_task(coroutine)
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        return task

    def _request_close(self, reason: str) -> None:
        if not self._close_event.is_set():
            self._close_reason = reason
            self._close_event.set()

    async def _interrupt_speech(self) -> None:
        await self._queue.interrupt()
        self._refresh_state()

    def _extend_engagement(self) -> None:
        self._engaged_until = self._clock() + self._settings_store.load().engagement_window_seconds

    def _admits_without_wake_word(self, now: float, entry_mode: str) -> bool:
        """Whether speech in the person's voice is a candidate without being cued. Ambient mode keeps the engagement window that every reply and turn renews. Wake-word mode needs the wake phrase for every request, and the only things that stand in for it are an answer to a question Basil is waiting on and the one request after a bare "Hey Basil"."""
        if entry_mode != "wake_word":
            return now < self._engaged_until
        if now < self._wake_only_until:
            return True
        ledger = self._orchestrator_ledger
        if ledger is not None and ledger.pending is not None:
            return True
        approval = self._voice_approval
        return approval is not None and now <= approval.expires_at

    def _derive_state(self) -> str:
        if self._suspended:
            return "suspended"
        if self._queue.is_speaking:
            return "speaking"
        if self._turns_in_flight > 0:
            return "thinking"
        if self._clock() < self._engaged_until:
            return "engaged"
        return "idle"

    def _derive_phase(self) -> str:
        """What the live pane's orb shows. Speaking over Basil is Hearing, and a failure stays as Error until the person next speaks."""
        if self._hearing:
            return "hearing"
        if self._queue.is_speaking:
            return "speaking"
        if self._activity.has_working_actions():
            return "working"
        if self._turns_in_flight > 0 or self._stage == "starting":
            return "thinking"
        if self._stage in ("checking", "transcribing"):
            return self._stage
        return "error" if self._activity.error_pending else "idle"

    def _refresh_phase(self) -> None:
        if self._mode != "session" or self._closing:
            return
        self._activity.set_phase(self._derive_phase())

    def _refresh_state(self) -> None:
        self._refresh_phase()
        new_state = self._derive_state()
        if new_state != self._state and not self._closing:
            self._state = new_state
            self._spawn(self._send_json({"type": "state", "state": new_state}))

    async def _ticker(self) -> None:
        while True:
            await asyncio.sleep(TICK_SECONDS)
            await self._deliver_supervision()
            self._start_progress_narration()
            self._sync_question()
            self._refresh_state()

    async def _warm_up(self) -> None:
        try:
            voice, rate = self._voice_and_rate()
            await self._services.tts.synthesize_pcm16("Ready.", voice, rate)
            await self._services.recognizer.warm_up()
        except Exception:
            logger.info("Voice Mode warm-up skipped", exc_info=True)

    async def _warm_up_model(self) -> None:
        """Load the models that will handle the first utterance now, rather than making that utterance wait for them. Loading one took about 16 seconds on this Mac."""
        try:
            if self._settings_store.load().entry_mode == "ambient":
                await self._listening_model()
            await self._orchestrator_model()
        except Exception:
            logger.info("Voice Mode model warm-up skipped", exc_info=True)

    def _hold_wake_service(self, hold: bool) -> None:
        method = getattr(self._wake_service, "hold_for_voice_mode" if hold else "release_voice_mode_hold", None)
        if callable(method):
            try:
                method()
            except Exception:
                logger.warning("Voice Mode could not %s the wake word service", "hold" if hold else "release", exc_info=True)

    # ------------------------------------------------------------------ lifecycle

    async def run(self) -> None:
        """Run after the route accepted the socket and claimed the session slot. Never raises."""
        try:
            if not await self._await_hello():
                return
            problem = self._preflight()
            if problem is not None:
                await self._send_error(*problem)
                await self._finish(CLOSE_PRECONDITION, problem[0])
                return
            await self._start()
            settings = self._settings_store.load()
            await self._send_json(
                {"type": "ready", "protocol": PROTOCOL_VERSION, "mode": self._mode, "entry_mode": settings.entry_mode, "voice": settings.voice}
            )
            if self._mode == "enrollment":
                await self._send_enrollment_progress()
            else:
                self._refresh_state()
            receiver = asyncio.get_running_loop().create_task(self._receive_loop())
            closer = asyncio.get_running_loop().create_task(self._close_event.wait())
            await asyncio.wait({receiver, closer}, return_when=asyncio.FIRST_COMPLETED)
            for task in (receiver, closer):
                task.cancel()
            await asyncio.gather(receiver, closer, return_exceptions=True)
            await self._finish(1000, self._close_reason or "client_closed")
        except Exception:
            logger.exception("Voice Mode session failed")
            try:
                await self._send_error("internal", "Voice Mode stopped unexpectedly.")
                await self._finish(CLOSE_INTERNAL, "internal")
            except Exception:
                pass
        finally:
            await self._shutdown()

    async def _await_hello(self) -> bool:
        try:
            message = await asyncio.wait_for(self._websocket.receive(), timeout=HELLO_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            await self._finish(CLOSE_HELLO_TIMEOUT, "hello_timeout")
            return False
        if message.get("type") == "websocket.disconnect":
            return False
        try:
            payload = json.loads(message.get("text") or "")
        except ValueError:
            payload = None
        if not isinstance(payload, dict) or payload.get("type") != "hello" or payload.get("protocol") != PROTOCOL_VERSION:
            await self._send_error("protocol", "Expected a hello message with protocol 1.")
            await self._finish(CLOSE_PRECONDITION, "protocol")
            return False
        route = payload.get("output_route")
        self._output_route = route if route in OUTPUT_ROUTES else "unknown"
        return True

    def _preflight(self) -> Optional[tuple[str, str]]:
        if not pack_is_installed():
            return "pack_missing", "The Voice Mode download is not installed."
        if self._mode == "enrollment":
            return None
        settings = self._settings_store.load()
        available, reason = self._services.recognizer.availability()
        if not available:
            return "asr_unavailable", reason or "No transcription model is available."
        if settings.entry_mode == "ambient":
            available, reason = self._services.recognizer.availability(local_only=True)
            if not available:
                return "asr_unavailable", reason or "No local transcription model is available."
        if settings.entry_mode == "wake_word" and not self._wake.available:
            return "internal", "The wake word model is unavailable."
        if settings.entry_mode == "ambient":
            # A listening model the person chose stands in for the model on this Mac.
            if not settings.listening_model and not local_reasoning_installed(self._model_usage):
                return "local_reasoning_required", "Ambient listening needs a local reasoning model installed."
        # The orchestrator does every piece of work, so Voice Mode needs a model for it: one the person chose, or one on this Mac.
        if not settings.orchestrator_model and not local_reasoning_installed(self._model_usage):
            return "orchestrator_model_required", "Voice Mode needs a reasoning model. Install one on this Mac or choose one under Models in the Voice Mode settings."
        return None

    async def _start(self) -> None:
        if self._mode == "session":
            self._started = True
            self._feed.start()
            self._hold_wake_service(True)
            self._tap.register()
            self._observer.start()
            self._queue.start()
            self._spawn(self._warm_up())
            self._spawn(self._warm_up_model())
        self._spawn(self._segment_worker())
        self._spawn(self._ticker())

    async def _finish(self, code: int, reason: str) -> None:
        self._closing = True
        try:
            async with self._send_lock:
                await self._websocket.send_json({"type": "closed", "reason": reason})
        except Exception:
            pass
        try:
            await self._websocket.close(code=code)
        except Exception:
            pass

    async def _shutdown(self) -> None:
        if self._shut_down:
            return
        self._shut_down = True
        self._closing = True
        for task in list(self._background):
            task.cancel()
        await asyncio.gather(*list(self._background), return_exceptions=True)
        self._write_session_digest()
        if self._mode == "session" and self._started:
            self._activity.end(self._close_reason or "closed")
            await self._feed.close()
            try:
                self._observer.stop()
            except Exception:
                logger.warning("Voice Mode could not unregister its task observer", exc_info=True)
            self._tap.unregister()
            await self._queue.close()
            self._hold_wake_service(False)
        await release_voice_services()

    # ------------------------------------------------------------------ receive

    async def _receive_loop(self) -> None:
        while True:
            try:
                message = await self._websocket.receive()
            except RuntimeError:
                self._request_close("client_disconnected")
                return
            if message.get("type") == "websocket.disconnect":
                self._request_close("client_disconnected")
                return
            data = message.get("bytes")
            if data is not None:
                await self._on_audio(data)
                continue
            text = message.get("text")
            if text is not None and not await self._on_text(text):
                self._request_close("client_stopped")
                return

    async def _on_text(self, text: str) -> bool:
        """Handle one client JSON message. Returns False when the client asked to stop."""
        try:
            payload = json.loads(text)
        except ValueError:
            await self._send_error("protocol", "Messages must be JSON.")
            return True
        if not isinstance(payload, dict):
            return True
        kind = payload.get("type")
        if kind == "stop":
            return False
        if kind == "output_route" and payload.get("route") in OUTPUT_ROUTES:
            self._output_route = payload["route"]
        elif kind == "playback_idle" and isinstance(payload.get("speech_id"), int):
            self._queue.on_playback_idle(payload["speech_id"])
            self._playback_ended_at = self._clock()
            if self._mode == "session":
                self._extend_engagement()
            self._refresh_state()
        elif kind == "suspend":
            await self._set_suspended(True)
        elif kind == "resume":
            await self._set_suspended(False)
        return True

    async def _set_suspended(self, suspended: bool) -> None:
        if self._mode != "session" or suspended == self._suspended:
            return
        self._suspended = suspended
        self._segmenter.reset()
        self._wake.reset()
        self._wake_marks.clear()
        while not self._segments.empty():
            self._segments.get_nowait()
        if suspended:
            await self._queue.interrupt()
        self._refresh_state()

    async def _on_audio(self, data: bytes) -> None:
        if len(data) < 3 or data[0] != 1 or (len(data) - 1) % 2:
            self._dropped_frames += 1
            return
        if self._suspended:
            return
        pcm = np.frombuffer(data, dtype="<i2", offset=1).astype(np.int16)
        fired = self._mode == "session" and self._wake.available and self._wake.feed(pcm)
        segments = self._segmenter.feed(pcm)
        if self._segmenter.in_speech or segments:
            self._last_user_speech = self._clock()
        if self._segmenter.in_speech != self._hearing:
            self._hearing = self._segmenter.in_speech
            if self._hearing:
                self._activity.clear_error()
            self._refresh_phase()
        if fired:
            self._wake_marks.append(self._segmenter.audio_clock_seconds)
            await self._on_wake()
        for segment in segments:
            self._enqueue_segment(segment)

    async def _on_wake(self) -> None:
        await self._send_json({"type": "earcon", "name": "listening"})
        self._extend_engagement()
        if self._queue.is_speaking and self._output_route == "headphones":
            await self._interrupt_speech()
        self._refresh_state()

    def _enqueue_segment(self, segment: SpeechSegment) -> None:
        while self._wake_marks and self._wake_marks[0] < segment.end_seconds - WAKE_MARK_RETENTION_SECONDS:
            self._wake_marks.popleft()
        cued = any(
            segment.start_seconds - WAKE_MATCH_MARGIN_SECONDS <= mark <= segment.end_seconds + WAKE_MATCH_MARGIN_SECONDS
            for mark in self._wake_marks
        )
        during_playback = self._queue.is_speaking or (self._clock() - self._playback_ended_at) < PLAYBACK_TAIL_SECONDS
        if self._segments.full():
            self._segments.get_nowait()
        self._segments.put_nowait(PendingSegment(segment, cued, during_playback))

    # ------------------------------------------------------------------ enrollment

    async def _send_enrollment_progress(self) -> None:
        await self._send_json(
            {
                "type": "enrollment_progress",
                "seconds": round(self._collector.seconds, 2),
                "segments": self._collector.segments,
                "target_seconds": self._collector.target_seconds,
                "prompt": self._collector.prompt,
            }
        )

    async def _process_enrollment_segment(self, segment: SpeechSegment) -> None:
        loop = asyncio.get_running_loop()
        embedding = await loop.run_in_executor(None, self._services.gate.embed, segment.audio)
        self._collector.add(embedding, segment.speech_seconds)
        if not self._collector.complete:
            await self._send_enrollment_progress()
            return
        await loop.run_in_executor(None, self._services.gate.save_profile, self._collector.embeddings(), self._collector.seconds)
        await self._send_json({"type": "enrollment_complete", "seconds": round(self._collector.seconds, 2), "segments": self._collector.segments})
        self._request_close("enrollment_complete")

    # ------------------------------------------------------------------ gate stack

    async def _segment_worker(self) -> None:
        while True:
            pending = await self._segments.get()
            try:
                if self._mode == "enrollment":
                    await self._process_enrollment_segment(pending.segment)
                else:
                    await self._process_segment(pending)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.warning("Voice Mode could not process a segment", exc_info=True)

    def _ambient_budget_available(self) -> bool:
        now = self._clock()
        while self._ambient_calls and now - self._ambient_calls[0] > 60.0:
            self._ambient_calls.popleft()
        if len(self._ambient_calls) >= AMBIENT_MAX_CLASSIFICATIONS_PER_MINUTE:
            return False
        self._ambient_calls.append(now)
        return True

    def _log(self, settings: VoiceSettings, score: Optional[float], speaker: str, text: Optional[str], addressed: bool, action: str, mode: str) -> None:
        if settings.shadow_mode:
            self._shadow_log.append(shadow_record(score=score, speaker_decision=speaker, text=text, addressed=addressed, action=action, mode=mode))

    async def _build_context(self, engaged: bool, assistant_speaking: bool, task_limit: int = FLOOR_CONTEXT_TASKS) -> VoiceContext:
        recent = await self._directory.recent(task_limit)
        return VoiceContext(
            engaged=engaged,
            assistant_speaking=assistant_speaking,
            focus=self._focus.snapshot(),
            recent_tasks=recent,
            pending_attention=[{"task_id": task_id, "title": title} for task_id, title in self._pending_attention.items()],
            recent_exchange=list(self._recent),
            commitments=await self._open_commitments(recent),
        )

    async def _process_segment(self, pending: PendingSegment) -> None:
        """Run one segment through the pipeline. Whatever the outcome, the transcribing and checking phases end with it."""
        try:
            await self._handle_segment(pending)
        finally:
            if self._stage in ("transcribing", "checking"):
                self._stage = None
                self._refresh_phase()

    async def _handle_segment(self, pending: PendingSegment) -> None:
        segment = pending.segment
        settings = self._settings_store.load()
        gate = self._services.gate
        loop = asyncio.get_running_loop()
        enrolled = gate.is_enrolled()
        score = await loop.run_in_executor(None, gate.score, segment.audio) if enrolled else None
        speaker = decide(score, settings.speaker_accept_threshold, settings.speaker_reject_threshold)
        now = self._clock()
        engaged = self._admits_without_wake_word(now, settings.entry_mode)
        ambient_on = settings.entry_mode == "ambient" and now >= self._ambient_paused_until
        admission = self._admission(pending, speaker, engaged, ambient_on, enrolled)
        if admission is not None:
            self._wake_only_until = 0.0
        if admission is None:
            reason = self._gate_reason(pending, speaker, settings.entry_mode == "ambient", ambient_on)
            if reason not in RESCUABLE_GATES or not await self._heard_missed_wake_phrase(pending, TRANSCRIBE_TIMEOUT_SECONDS):
                self._log(settings, score, speaker, None, False, reason, "gated")
                return
            pending.cued = True
            admission = "cued"
            self._extend_engagement()
        local_only = admission == "ambient"
        self._activity.clear_error()
        self._stage = "transcribing"
        self._refresh_phase()
        try:
            transcribed, raw = await bounded(self._services.recognizer.transcribe(segment.audio, local_only=local_only), TRANSCRIBE_TIMEOUT_SECONDS, "transcription")
        except RuntimeError:
            await self._send_error("asr_unavailable", "No local transcription model is available." if local_only else "No transcription model is available.")
            return
        if not transcribed:
            self._log(settings, score, speaker, None, False, "transcription_timeout", admission)
            return
        raw = raw.strip()
        logger.info("Voice Mode transcribed %d characters (%s admission)", len(raw), admission)
        if not raw:
            return
        if self._memory.matches(raw):
            self._log(settings, score, speaker, raw, False, "own_speech", admission)
            return
        cued = pending.cued or contains_wake_phrase(raw)
        text = strip_wake_phrase(raw) if cued else raw
        if cued:
            admission = "cued"
        self._last_user_speech = self._clock()
        if not text:
            self._extend_engagement()
            self._wake_only_until = self._clock() + settings.engagement_window_seconds
            self._log(settings, score, speaker, raw, True, "wake_only", admission)
            return
        speaking = self._queue.is_speaking
        if speaking and is_stop_command(text):
            await self._interrupt_speech()
            self._log(settings, score, speaker, text, True, "stop_speaking", admission)
            return
        if speaking and pending.during_playback:
            await self._interrupt_speech()
        if await self._handle_confirmation(text):
            self._log(settings, score, speaker, text, True, "confirmation", admission)
            return
        if await self._handle_voice_approval(text, speaker):
            self._log(settings, score, speaker, text, True, "voice_approval", admission)
            return
        if is_approval_attempt(text) and self._clock() - self._last_approval_at < APPROVAL_CONTEXT_SECONDS:
            self._extend_engagement()
            self._speak(APPROVAL_REFUSAL_TEXT)
            self._log(settings, score, speaker, text, True, "approval_refused", admission)
            return
        ambient_uncued = admission == "ambient"
        if ambient_uncued:
            if len(text.split()) < MIN_AMBIENT_WORDS:
                self._log(settings, score, speaker, text, False, "too_short", admission)
                self._activity.overheard(text, "too_short")
                return
            if not self._ambient_budget_available():
                self._log(settings, score, speaker, text, False, "rate_limited", admission)
                self._activity.overheard(text, "rate_limited")
                return
        if ambient_uncued:
            try:
                addressed = await self._listening_check(text, assistant_speaking=pending.during_playback)
            except ListeningCheckUnavailable as unavailable:
                self._note_listening_problem(unavailable.reason)
                self._log(settings, score, speaker, text, False, unavailable.reason, admission)
                self._activity.overheard(text, unavailable.reason)
                return
            self._listening_problem = None
            if not addressed:
                self._log(settings, score, speaker, text, False, "not_addressed", admission)
                self._activity.overheard(text, "not_addressed")
                return
        self._log(settings, score, speaker, text, True, "orchestrator", admission)
        await self._handle_addressed(text)

    async def _handle_confirmation(self, text: str) -> bool:
        return await self._handle_orchestrator_confirmation(text)
