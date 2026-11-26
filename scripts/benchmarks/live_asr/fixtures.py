"""Fixture manifest and audio slicing for the live-ASR replay benchmark.

Audio is read in place from ~/.basil/meetings/<id>/audio.wav (16 kHz mono 16-bit PCM) and never copied. Reference text comes from each meeting's post-processed transcript.json, mapped from the logical meeting timeline back to positions in the audio file.
"""
from __future__ import annotations

import json
import re
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

SAMPLE_RATE = 16000
MEETINGS_DIRECTORY = Path.home() / ".basil" / "meetings"


@dataclass(frozen=True)
class Fixture:
    fixture_id: str
    mic_meeting: str
    system_meeting: str
    start_seconds: float
    duration_seconds: float
    rationale: str


# Meeting ids may be a unique prefix; `resolve_meeting_id` fails loudly when a prefix is ambiguous or missing.
FIXTURES: Dict[str, Fixture] = {
    "F1": Fixture(
        "F1", "1F1167F6-7A87-4DFF-8EFD-6521178C6E4B", "DE785EBD-79B6-48DA-B9BB-89BF3E0CB57F", 300.0, 300.0,
        "Saturation reproduction: the 2026-11-20 call that raised the 'working at its limit' card, from the minute it appeared.",
    ),
    "F2a": Fixture(
        "F2a", "738B5617-9EB5-4BCD-B7E8-3451B8248A06", "842CDA55-9C85-489A-9733-34D10BE60109", 0.0, 420.0,
        "Unclosed-recording pair (no end_time), the same signature as recordings that stalled.",
    ),
    "F2b": Fixture("F2b", "54BEB370", "F63FF3E3", 0.0, 300.0, "Unclosed-recording pair, first 300 s."),
    "F2c": Fixture("F2c", "8A24A44D-33B1-475B-A2CE-3E810ED1D92E", "0158E805-60A3-417B-851D-07E263E54E69", 0.0, 111.0, "Unclosed-recording pair, the first 111 s on both streams."),
    "F3a": Fixture("F3a", "424CDF96", "9E738A7C", 0.0, 300.0, "Lost-audio pair: system audio duration_seconds disagrees with its timeline span."),
    "F3b": Fixture("F3b", "06CCD072", "36D70FBE", 0.0, 300.0, "Fragmented timelines: 19 and 9 stream ranges."),
    "F4": Fixture("F4", "466449D2", "169EF960", 1800.0, 300.0, "Healthy long reference pair."),
}


def resolve_meeting_id(prefix: str, meetings_directory: Path = MEETINGS_DIRECTORY) -> str:
    exact = meetings_directory / prefix
    if exact.is_dir():
        return prefix
    matches = sorted(path.name for path in meetings_directory.iterdir() if path.is_dir() and path.name.startswith(prefix))
    if len(matches) != 1:
        raise LookupError(f"Meeting id prefix {prefix!r} matched {len(matches)} meetings in {meetings_directory}")
    return matches[0]


def read_wav_samples(path: Path, start_seconds: float, duration_seconds: float) -> np.ndarray:
    """Return float32 mono samples in [-1, 1]; refuse any format other than 16 kHz mono 16-bit PCM."""
    with wave.open(str(path), "rb") as handle:
        if handle.getframerate() != SAMPLE_RATE or handle.getnchannels() != 1 or handle.getsampwidth() != 2:
            raise ValueError(
                f"{path} is {handle.getframerate()} Hz, {handle.getnchannels()} channel(s), {handle.getsampwidth() * 8}-bit; "
                f"expected {SAMPLE_RATE} Hz mono 16-bit PCM"
            )
        total_frames = handle.getnframes()
        first = min(total_frames, max(0, int(start_seconds * SAMPLE_RATE)))
        count = min(total_frames - first, int(duration_seconds * SAMPLE_RATE))
        handle.setpos(first)
        raw = handle.readframes(count)
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def load_slice(meeting_id: str, start_seconds: float, duration_seconds: float, meetings_directory: Path = MEETINGS_DIRECTORY) -> np.ndarray:
    resolved = resolve_meeting_id(meeting_id, meetings_directory)
    audio_path = meetings_directory / resolved / "audio.wav"
    if not audio_path.exists():
        raise FileNotFoundError(f"{audio_path} does not exist")
    return read_wav_samples(audio_path, start_seconds, duration_seconds)


def timeline_ranges(meeting_directory: Path) -> List[Tuple[float, float]]:
    metadata = json.loads((meeting_directory / "metadata.json").read_text())
    return [(float(entry["start"]), float(entry["end"])) for entry in metadata.get("stream_timeline_ranges") or []]


def timeline_to_audio(ranges: Sequence[Tuple[float, float]], timeline_seconds: float) -> Optional[float]:
    """Map a logical meeting-timeline time to a position in audio.wav, or None when it falls in a gap the file does not contain.

    The recorder concatenates the stream ranges into audio.wav, so audio time is the sum of earlier range lengths plus the offset inside the range.
    """
    if not ranges:
        return timeline_seconds
    audio_offset = 0.0
    for start, end in ranges:
        if start <= timeline_seconds < end:
            return audio_offset + (timeline_seconds - start)
        audio_offset += end - start
    return None


def normalize_words(text: str) -> List[str]:
    lowered = text.lower().replace("\u2019", "'")
    # A contraction split across two pushes ("don" then "'t") is one word.
    return re.findall(r"[a-z0-9']+", re.sub(r"\s+'", "'", lowered))


def reference_text(meeting_id: str, start_seconds: float, end_seconds: float, meetings_directory: Path = MEETINGS_DIRECTORY) -> str:
    """Words of the post-processed transcript whose segment starts inside the audio window."""
    resolved = resolve_meeting_id(meeting_id, meetings_directory)
    meeting_directory = meetings_directory / resolved
    transcript_path = meeting_directory / "transcript.json"
    if not transcript_path.exists():
        return ""
    ranges = timeline_ranges(meeting_directory)
    words: List[str] = []
    for segment in json.loads(transcript_path.read_text()).get("segments", []):
        text = segment.get("text")
        if not text:
            continue
        position = timeline_to_audio(ranges, float(segment.get("start", 0.0)))
        if position is not None and start_seconds <= position < end_seconds:
            words.extend(normalize_words(text))
    return " ".join(words)


def load_fixture_audio(fixture: Fixture, meetings_directory: Path = MEETINGS_DIRECTORY) -> Dict[str, np.ndarray]:
    """Equal-length microphone and system-audio slices for a fixture."""
    mic = load_slice(fixture.mic_meeting, fixture.start_seconds, fixture.duration_seconds, meetings_directory)
    system = load_slice(fixture.system_meeting, fixture.start_seconds, fixture.duration_seconds, meetings_directory)
    length = min(mic.size, system.size)
    if length == 0:
        raise ValueError(f"Fixture {fixture.fixture_id} produced an empty slice (start {fixture.start_seconds} s is past the end of a recording)")
    return {"Microphone": mic[:length], "System Audio": system[:length]}


def load_fixture_references(fixture: Fixture, audio_seconds: float, meetings_directory: Path = MEETINGS_DIRECTORY) -> Dict[str, str]:
    end = fixture.start_seconds + audio_seconds
    return {
        "Microphone": reference_text(fixture.mic_meeting, fixture.start_seconds, end, meetings_directory),
        "System Audio": reference_text(fixture.system_meeting, fixture.start_seconds, end, meetings_directory),
    }
