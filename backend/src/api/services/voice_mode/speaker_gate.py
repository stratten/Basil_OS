"""Speaker verification with the WeSpeaker ResNet34 ONNX model. Only embeddings are stored, never audio."""

from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timezone
from typing import Optional

import numpy as np

from api.core.atomic_text import atomic_write_text

from . import paths

logger = logging.getLogger(__name__)

EMBEDDING_DIMENSION = 256
MIN_AUDIO_SECONDS = 0.8
MAX_AUDIO_SECONDS = 10.0
SAMPLE_RATE = 16000
_TORCH_LOCK = threading.Lock()


def decide(score: Optional[float], accept: float, reject: float) -> str:
    """Return accept, uncertain, reject, or no_profile for a similarity score."""
    if score is None:
        return "no_profile"
    if score >= accept:
        return "accept"
    if score < reject:
        return "reject"
    return "uncertain"


class SpeakerGate:
    def __init__(self) -> None:
        self._session = None
        self._input_name: Optional[str] = None
        self._profile: Optional[np.ndarray] = None
        self._profile_loaded = False

    def _ensure_session(self) -> None:
        if self._session is not None:
            return
        import onnxruntime as ort

        self._session = ort.InferenceSession(str(paths.speaker_model_path()), providers=["CPUExecutionProvider"])
        self._input_name = self._session.get_inputs()[0].name

    def embed(self, audio: np.ndarray) -> Optional[np.ndarray]:
        """Return an L2-normalized 256-dimension embedding, or None when the audio is shorter than 0.8 seconds."""
        if audio.size < int(MIN_AUDIO_SECONDS * SAMPLE_RATE):
            return None
        self._ensure_session()
        clipped = audio[: int(MAX_AUDIO_SECONDS * SAMPLE_RATE)].astype(np.float32, copy=False)
        with _TORCH_LOCK:
            import torch
            import torchaudio.compliance.kaldi as kaldi

            waveform = torch.from_numpy(np.ascontiguousarray(clipped)).unsqueeze(0) * (1 << 15)
            features = kaldi.fbank(
                waveform,
                num_mel_bins=80,
                frame_length=25,
                frame_shift=10,
                dither=0.0,
                sample_frequency=SAMPLE_RATE,
                window_type="hamming",
                use_energy=False,
            )
            features = features - features.mean(dim=0, keepdim=True)
            batch = features.unsqueeze(0).numpy().astype(np.float32)
        embedding = self._session.run(None, {self._input_name: batch})[0][0]
        norm = float(np.linalg.norm(embedding))
        return embedding / norm if norm > 0 else None

    def is_enrolled(self) -> bool:
        return paths.speaker_profile_path().is_file()

    def _load_profile(self) -> Optional[np.ndarray]:
        if self._profile_loaded:
            return self._profile
        self._profile_loaded = True
        try:
            raw = json.loads(paths.speaker_profile_path().read_text(encoding="utf-8"))
            vector = np.asarray(raw["embedding"], dtype=np.float32)
            self._profile = vector if vector.shape == (EMBEDDING_DIMENSION,) else None
        except (OSError, ValueError, KeyError):
            self._profile = None
        return self._profile

    def score(self, audio: np.ndarray) -> Optional[float]:
        """Cosine similarity to the enrolled profile, or None when no profile exists or the audio is too short."""
        profile = self._load_profile()
        if profile is None:
            return None
        embedding = self.embed(audio)
        if embedding is None:
            return None
        return float(np.dot(profile, embedding))

    def save_profile(self, embeddings: list[np.ndarray], seconds: float) -> None:
        if not embeddings:
            raise ValueError("At least one embedding is required")
        centroid = np.mean(np.stack(embeddings), axis=0)
        centroid = centroid / np.linalg.norm(centroid)
        payload = {
            "version": 1,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "segments": len(embeddings),
            "seconds": round(float(seconds), 2),
            "embedding": [float(value) for value in centroid],
        }
        atomic_write_text(paths.speaker_profile_path(), json.dumps(payload))
        self._profile = centroid.astype(np.float32)
        self._profile_loaded = True

    def delete_profile(self) -> None:
        try:
            paths.speaker_profile_path().unlink()
        except FileNotFoundError:
            pass
        self._profile = None
        self._profile_loaded = True
