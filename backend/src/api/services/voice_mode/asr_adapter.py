"""In-memory speech recognition for Voice Mode. Ambient listening, where recognition is the step that decides whether to pay attention, only ever uses a local model. Wake-word turns, the follow-up window, and barge-ins use whichever transcription model is selected, local or cloud, exactly as dictation does."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable, Optional

import numpy as np

logger = logging.getLogger(__name__)

CLOUD_SERVICE_CLASS_NAMES = frozenset({"OpenAIWhisperAPITranscriptionService"})


def resolve_local_transcription_service() -> Optional[Any]:
    """Return a local transcription service, or None when only a cloud service is available."""
    from api.dependencies import resolve_transcription_service

    try:
        service = resolve_transcription_service()
    except Exception:
        logger.warning("Voice Mode could not resolve a transcription service", exc_info=True)
        return None
    if service is not None and type(service).__name__ not in CLOUD_SERVICE_CLASS_NAMES:
        return service
    try:
        from api.main import app

        shared = getattr(getattr(app.state, "wake_word_service", None), "transcription_service", None)
    except Exception:
        shared = None
    if shared is not None and type(shared).__name__ not in CLOUD_SERVICE_CLASS_NAMES:
        return shared
    return None


def resolve_configured_transcription_service() -> Optional[Any]:
    """Return the transcription service the user selected, local or cloud, or None when it cannot be resolved."""
    from api.dependencies import resolve_transcription_service

    try:
        return resolve_transcription_service()
    except Exception:
        logger.warning("Voice Mode could not resolve a transcription service", exc_info=True)
        return None


def _transcribe_with_parakeet(service: Any, audio: np.ndarray) -> str:
    words = service.transcribe_array(audio)
    return " ".join(str(item[0]).strip() for item in words if str(item[0]).strip()).strip()


def _transcribe_with_whisper(service: Any, audio: np.ndarray) -> str:
    from api.services.transcription.processing.audio_utils import rms_normalize_audio

    if not service.is_model_loaded():
        service.load_model()
    prepared = audio
    if float(np.sqrt(np.mean(prepared.astype(np.float64) ** 2))) > 1e-8:
        prepared = rms_normalize_audio(prepared)
    with service.model_manager.acquire_warm_pipeline(priority="live") as pipe:
        result = pipe(prepared, return_timestamps=True)
    if isinstance(result, dict):
        chunks = result.get("chunks")
        if isinstance(chunks, list) and chunks:
            return "".join(str(chunk.get("text", "")) for chunk in chunks).strip()
        return str(result.get("text", "")).strip()
    return str(result).strip()


LOCAL_ONLY_MESSAGE = "No local transcription model is available. Ambient listening transcribes everything you say before it decides whether it was meant for Basil, so it only uses a local model. Select one in Settings > Models > Transcription."
CONFIGURED_MESSAGE = "No transcription model is available. Select one in Settings > Models > Transcription."


class SpeechRecognizer:
    """Transcribes mono 16 kHz float32 audio in memory. `local_only` restricts the call to a local model; without it the selected model is used, cloud included."""

    def __init__(
        self,
        local_resolver: Callable[[], Optional[Any]] = resolve_local_transcription_service,
        configured_resolver: Callable[[], Optional[Any]] = resolve_configured_transcription_service,
    ) -> None:
        self._resolvers = {True: local_resolver, False: configured_resolver}
        self._services: dict[bool, Optional[Any]] = {True: None, False: None}

    def availability(self, local_only: bool = False) -> tuple[bool, Optional[str]]:
        """Resolve the service afresh, so a model the user changed between sessions is picked up."""
        service = self._resolvers[local_only]()
        self._services[local_only] = service
        if service is None:
            return False, LOCAL_ONLY_MESSAGE if local_only else CONFIGURED_MESSAGE
        return True, None

    async def warm_up(self) -> None:
        """Load a local model before the first real segment. A cloud model needs no warm-up, and a request here would only cost money."""
        service = self._services[False] or self._resolvers[False]()
        if service is None or hasattr(service, "transcribe_without_history"):
            return
        self._services[False] = service
        await self.transcribe(np.zeros(16000, dtype=np.float32))

    async def transcribe(self, audio: np.ndarray, local_only: bool = False) -> str:
        """Raises RuntimeError when no usable service exists or the service has no in-memory path."""
        service = self._services[local_only] or self._resolvers[local_only]()
        if service is None:
            raise RuntimeError("No transcription model is available")
        self._services[local_only] = service
        loop = asyncio.get_running_loop()
        if hasattr(service, "transcribe_without_history"):
            return await service.transcribe_without_history(np.asarray(audio, dtype=np.float32).tobytes(), language="en")
        if hasattr(service, "transcribe_array"):
            return await loop.run_in_executor(None, _transcribe_with_parakeet, service, audio)
        if hasattr(service, "model_manager") and hasattr(service.model_manager, "acquire_warm_pipeline"):
            return await loop.run_in_executor(None, _transcribe_with_whisper, service, audio)
        raise RuntimeError(f"{type(service).__name__} has no in-memory transcription path")
