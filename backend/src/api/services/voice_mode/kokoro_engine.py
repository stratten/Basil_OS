"""Loads the vendored Kokoro model from the installed voice pack and turns phoneme strings into audio."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Optional

import numpy as np

from . import paths
from .pack_manifest import ALLOWED_VOICES, BRITISH_VOICE_PREFIX, KOKORO_REPO
from .phonemizer import get_phonemizer

logger = logging.getLogger(__name__)

SAMPLE_RATE = 24000


class KokoroEngine:
    """Blocking engine. Callers serialize access (see `TextToSpeech`)."""

    def __init__(self, kokoro_directory: Optional[Path] = None) -> None:
        self._directory = kokoro_directory
        self._model = None
        self._voices: dict[str, object] = {}

    @property
    def directory(self) -> Path:
        return self._directory or paths.kokoro_dir()

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def load(self) -> None:
        if self._model is not None:
            return
        import mlx.core as mx

        from api.vendor.mlx_kokoro.kokoro import Model, ModelConfig

        config = json.loads((self.directory / "config.json").read_text(encoding="utf-8"))
        model = Model(ModelConfig.from_dict(config), repo_id=KOKORO_REPO)
        weights = mx.load(str(self.directory / "kokoro-v1_0.safetensors"))
        weights = model.sanitize(weights)
        model.load_weights(list(weights.items()))
        mx.eval(model.parameters())
        self._model = model
        logger.info("Kokoro voice model loaded")

    def unload(self) -> None:
        self._model = None
        self._voices.clear()
        try:
            import mlx.core as mx

            mx.clear_cache()
        except Exception:
            logger.debug("MLX cache clear skipped", exc_info=True)

    def _voice(self, name: str):
        if name not in ALLOWED_VOICES:
            raise ValueError(f"Unknown voice {name!r}")
        cached = self._voices.get(name)
        if cached is None:
            import mlx.core as mx

            cached = mx.load(str(self.directory / "voices" / f"{name}.safetensors"))["voice"]
            self._voices[name] = cached
        return cached

    def synthesize(self, text: str, voice: str, speed: float) -> np.ndarray:
        """Return mono float32 audio at 24 kHz for the text, or an empty array when nothing is speakable."""
        import mlx.core as mx

        self.load()
        british = voice.startswith(BRITISH_VOICE_PREFIX)
        voice_tensor = self._voice(voice)
        pieces: list[np.ndarray] = []
        for phonemes in get_phonemizer().phonemize(text, british):
            reference = voice_tensor[len(phonemes) - 1]
            audio = self._model(phonemes, reference, float(speed))
            mx.eval(audio)
            pieces.append(np.array(audio).astype(np.float32).reshape(-1))
        if not pieces:
            return np.zeros(0, dtype=np.float32)
        return np.concatenate(pieces)


def to_pcm16(audio: np.ndarray) -> bytes:
    """Convert float audio in [-1, 1] to little-endian Int16 bytes."""
    clipped = np.clip(audio, -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()
