"""Lazily created heavy services for Voice Mode and the one-session-at-a-time slot."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from .asr_adapter import SpeechRecognizer
from .feed_events import publish_status_changed
from .intent import IntentClassifier
from .recap import RecapGenerator
from .speaker_gate import SpeakerGate
from .text_to_speech import TextToSpeech


@dataclass
class VoiceServices:
    tts: TextToSpeech
    recognizer: SpeechRecognizer
    gate: SpeakerGate
    classifier: IntentClassifier
    recap_generator: RecapGenerator


_services: Optional[VoiceServices] = None
_active_session: Optional[object] = None
_panel_source: Optional[object] = None


def get_voice_services() -> VoiceServices:
    global _services
    if _services is None:
        _services = VoiceServices(
            tts=TextToSpeech(),
            recognizer=SpeechRecognizer(),
            gate=SpeakerGate(),
            classifier=IntentClassifier(),
            recap_generator=RecapGenerator(),
        )
    return _services


async def release_voice_services() -> None:
    """Unload Kokoro and stop its executor. Safe to call when nothing was created."""
    global _services
    services, _services = _services, None
    if services is None:
        return
    try:
        await services.tts.unload()
    finally:
        services.tts.shutdown()


def claim_session(session: object) -> bool:
    """Take the single session slot. Returns False when another session holds it."""
    global _active_session
    if _active_session is not None:
        return False
    _active_session = session
    publish_status_changed()
    return True


def attach_panel_source(owner: object, source: object) -> None:
    """The session route claims the slot with its WebSocket before the session object exists. This names the session that answers for the slot's live snapshot, and only while that WebSocket still holds the slot."""
    global _panel_source
    if _active_session is owner:
        _panel_source = source


def release_session(session: object) -> None:
    global _active_session, _panel_source
    if _active_session is session:
        _active_session = None
        _panel_source = None
        publish_status_changed()


def session_is_active() -> bool:
    return _active_session is not None


async def active_session_panel() -> Optional[dict]:
    """The live session's panel snapshot, or None when no session is running or the session offers none (an enrollment session)."""
    snapshot = getattr(_panel_source or _active_session, "panel_snapshot", None)
    if not callable(snapshot):
        return None
    return await snapshot()
