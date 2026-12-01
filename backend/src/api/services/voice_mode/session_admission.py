"""How a heard segment enters the pipeline, and why one is turned away."""

from __future__ import annotations

import logging
from typing import Optional

from .session_support import bounded
from .utterance_text import contains_wake_phrase

logger = logging.getLogger(__name__)

GATE_SPEAKER_REJECTED = "speaker_rejected"
GATE_NOT_BARGE_SPEAKER = "not_barge_speaker"
GATE_AMBIENT_PAUSED = "ambient_paused"
GATE_NO_WAKE_WORD = "no_wake_word"
# A segment turned away only because nothing cued it can still be a request that begins "Hey Basil", which the acoustic detector missed. The other reasons are final.
RESCUABLE_GATES = frozenset({GATE_AMBIENT_PAUSED, GATE_NO_WAKE_WORD})


class SessionAdmissionMixin:
    def _barge_allowed(self, speaker: str) -> bool:
        return speaker == "accept" or (speaker == "no_profile" and self._output_route == "headphones")

    def _admission(self, pending, speaker: str, engaged: bool, ambient_on: bool, enrolled: bool = True) -> Optional[str]:
        """Decide how a segment enters the pipeline. Ambient listening does not need a voiceprint: with none, any speech is a candidate, and the addressed check decides. With a voiceprint, only the enrolled voice is a candidate, and a segment too short to score does not count as that voice."""
        if pending.cued:
            return "cued"
        if speaker == "reject":
            return None
        if pending.during_playback:
            return "barge" if self._barge_allowed(speaker) else None
        if engaged and speaker in ("accept", "uncertain", "no_profile"):
            return "engaged"
        if ambient_on and (speaker == "accept" or (speaker == "no_profile" and not enrolled)):
            return "ambient"
        return None

    def _gate_reason(self, pending, speaker: str, ambient_requested: bool, ambient_on: bool) -> str:
        """Why `_admission` turned a segment away, so the shadow log says what happened to speech that was never transcribed."""
        if speaker == "reject":
            return GATE_SPEAKER_REJECTED
        if pending.during_playback:
            return GATE_NOT_BARGE_SPEAKER
        if ambient_requested and not ambient_on:
            return GATE_AMBIENT_PAUSED
        return GATE_NO_WAKE_WORD

    async def _heard_missed_wake_phrase(self, pending, timeout_seconds: float) -> bool:
        """Whether speech nothing cued begins with "Hey Basil" in its transcript. The check uses a model on this Mac only, so speech that is not meant for Basil never leaves the computer, and nothing is shown or kept about a segment that does not start with the wake phrase."""
        try:
            completed, raw = await bounded(self._services.recognizer.transcribe(pending.segment.audio, local_only=True), timeout_seconds, "the wake phrase check")
        except RuntimeError:
            return False
        if not completed or not raw:
            return False
        if not contains_wake_phrase(raw.strip()):
            return False
        logger.info("Voice Mode heard the wake phrase in speech the detector missed")
        return True
