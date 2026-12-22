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


class KokoroOnnxEngine:
    """Cross-platform ONNX Runtime Kokoro engine for Windows and Linux Voice Mode."""

    def __init__(self, kokoro_directory: Optional[Path] = None) -> None:
        self._directory = kokoro_directory
        self._session: object | None = None
        self._voices: dict[str, np.ndarray] = {}

    @property
    def directory(self) -> Path:
        return self._directory or paths.kokoro_dir()

    @property
    def is_loaded(self) -> bool:
        return self._session is not None

    def load(self) -> None:
        if self._session is not None:
            return
        import onnxruntime as ort

        model_path = self.directory / "kokoro-v1_0.onnx"
        if not model_path.exists():
            raise FileNotFoundError(f"Kokoro ONNX model not found at {model_path}")
        available = ort.get_available_providers()
        preferred = [
            provider
            for provider in ("DmlExecutionProvider", "CUDAExecutionProvider", "CPUExecutionProvider")
            if provider in available
        ] or ["CPUExecutionProvider"]
        self._session = ort.InferenceSession(str(model_path), providers=preferred)
        logger.info("Kokoro ONNX voice model loaded with providers=%s", preferred)

    def unload(self) -> None:
        self._session = None
        self._voices.clear()

    def _voice(self, name: str) -> np.ndarray:
        if name not in ALLOWED_VOICES:
            raise ValueError(f"Unknown voice {name!r}")
        cached = self._voices.get(name)
        if cached is None:
            npy_path = self.directory / "voices" / f"{name}.npy"
            if not npy_path.exists():
                raise FileNotFoundError(f"Kokoro ONNX voice file not found at {npy_path}")
            cached = np.load(str(npy_path)).astype(np.float32)
            self._voices[name] = cached
        return cached

    def synthesize(self, text: str, voice: str, speed: float) -> np.ndarray:
        """Return mono float32 audio at 24 kHz using ONNX Runtime."""
        self.load()
        assert self._session is not None
        british = voice.startswith(BRITISH_VOICE_PREFIX)
        voice_table = self._voice(voice)
        pieces: list[np.ndarray] = []
        for phonemes in get_phonemizer().phonemize(text, british):
            token_ids = np.array([[0, *[ord(ch) % 178 for ch in phonemes], 0]], dtype=np.int64)
            style_index = min(max(len(phonemes) - 1, 0), voice_table.shape[0] - 1)
            style = voice_table[style_index : style_index + 1]
            speed_arr = np.array([float(speed)], dtype=np.float32)
            outputs = self._session.run(  # type: ignore[attr-defined]
                None,
                {"tokens": token_ids, "style": style, "speed": speed_arr},
            )
            pieces.append(np.asarray(outputs[0], dtype=np.float32).reshape(-1))
        if not pieces:
            return np.zeros(0, dtype=np.float32)
        return np.concatenate(pieces)


def create_kokoro_engine(kokoro_directory: Optional[Path] = None) -> KokoroEngine | KokoroOnnxEngine:
    """Return the platform-appropriate Kokoro TTS engine (MLX on macOS ARM64, ONNX elsewhere)."""
    import platform
    import sys

    if sys.platform == "darwin" and platform.machine().lower() in ("arm64", "aarch64"):
        return KokoroEngine(kokoro_directory)
    return KokoroOnnxEngine(kokoro_directory)


def to_pcm16(audio: np.ndarray) -> bytes:
    """Convert float audio in [-1, 1] to little-endian Int16 bytes."""
    clipped = np.clip(audio, -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()
