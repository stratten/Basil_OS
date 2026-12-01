"""Synthesizes a spoken sequence into the single WAV file the validation app replays as its microphone.

The file is written to `fixtures/audio/transcription-acceptance.wav` inside one validation session folder, which is the path `ValidationSyntheticAudioCaptureSource` reads when Voice Mode starts its audio engine. It is 16 kHz mono 16-bit PCM. Each line is rendered with the macOS `say` command and `afconvert`, then padded with silence.
"""

from __future__ import annotations

import subprocess
import tempfile
import wave
from pathlib import Path

from scenarios import Sequence

SAMPLE_RATE = 16_000
SAMPLE_WIDTH_BYTES = 2
SPEECH_RATE_WORDS_PER_MINUTE = 175
LEAD_IN_SECONDS = 3.0
FIXTURE_RELATIVE_PATH = Path("fixtures") / "audio" / "transcription-acceptance.wav"


def session_root(session_name: str) -> Path:
    return Path.home() / "Library" / "Application Support" / "BasilValidation" / "sessions" / session_name


def _render_line(text: str, voice: str, directory: Path, index: int) -> bytes:
    aiff = directory / f"line-{index}.aiff"
    wav = directory / f"line-{index}.wav"
    subprocess.run(["say", "-v", voice, "-r", str(SPEECH_RATE_WORDS_PER_MINUTE), "-o", str(aiff), text], check=True)
    subprocess.run(["afconvert", "-f", "WAVE", "-d", f"LEI16@{SAMPLE_RATE}", "-c", "1", str(aiff), str(wav)], check=True)
    with wave.open(str(wav), "rb") as reader:
        if reader.getframerate() != SAMPLE_RATE or reader.getnchannels() != 1 or reader.getsampwidth() != SAMPLE_WIDTH_BYTES:
            raise RuntimeError(f"Unexpected audio format for line {index}")
        return reader.readframes(reader.getnframes())


def _silence(seconds: float) -> bytes:
    return b"\x00" * (int(seconds * SAMPLE_RATE) * SAMPLE_WIDTH_BYTES)


def build(sequence: Sequence, session_name: str) -> tuple[Path, float]:
    """Writes the sequence's audio into the session and returns the file path and its length in seconds."""
    destination = session_root(session_name) / FIXTURE_RELATIVE_PATH
    if not destination.parent.parent.parent.exists():
        raise FileNotFoundError(f"Validation session '{session_name}' does not exist; start it with scripts/run-basil-validation.sh first.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    frames = bytearray(_silence(LEAD_IN_SECONDS))
    with tempfile.TemporaryDirectory() as scratch:
        for index, step in enumerate(sequence.steps):
            frames += _render_line(step.text, step.voice, Path(scratch), index)
            frames += _silence(step.gap_after_seconds)
    temporary = destination.with_suffix(".wav.partial")
    with wave.open(str(temporary), "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(SAMPLE_WIDTH_BYTES)
        writer.setframerate(SAMPLE_RATE)
        writer.writeframes(bytes(frames))
    temporary.replace(destination)
    return destination, len(frames) / (SAMPLE_RATE * SAMPLE_WIDTH_BYTES)


def remove(session_name: str) -> None:
    """Removes the fixture so the app goes back to the real microphone."""
    (session_root(session_name) / FIXTURE_RELATIVE_PATH).unlink(missing_ok=True)
