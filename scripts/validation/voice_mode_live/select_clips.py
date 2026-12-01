#!/usr/bin/env python3
"""Cuts real clips of the owner's recordings into the local-only corpus the direct-session runner plays.

Addressed clips are the owner's own short dictation recordings, found by transcript id in the local database, which is opened read-only. Room clips are stretches of meeting audio where the transcript attributes the speech to the system-audio track, so someone other than the owner is talking. Everything is written under `local/voice-mode-live/clips/`, which Git ignores, as 16 kHz mono 16-bit WAV files plus a manifest with the ground-truth transcript of each clip. Nothing is uploaded or sent anywhere.

    .venv/bin/python scripts/validation/voice_mode_live/select_clips.py --dictation b7393aaf,cd232218 --meetings 3
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import subprocess
import wave
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
CLIP_DIRECTORY = REPO_ROOT / "local" / "voice-mode-live" / "clips"
MANIFEST_PATH = CLIP_DIRECTORY / "manifest.json"
HOME = Path.home()
DATABASE = HOME / ".basil" / "knowledge_base.db"
MEETINGS = HOME / ".basil" / "meetings"
ROOM_MINIMUM_SECONDS = 6.0
ROOM_MAXIMUM_SECONDS = 11.0
HEADER = re.compile(r"^\[(\d+):(\d{2})\]\s+(.+?)\s*$")


def _convert(source: Path, destination: Path) -> float:
    """Converts any audio file to 16 kHz mono 16-bit PCM and returns its length in seconds."""
    subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", str(source), str(destination)], check=True)
    with wave.open(str(destination), "rb") as reader:
        return reader.getnframes() / reader.getframerate()


def _cut(source: Path, destination: Path, start: float, end: float) -> None:
    with wave.open(str(source), "rb") as reader:
        rate = reader.getframerate()
        reader.setpos(int(start * rate))
        frames = reader.readframes(int((end - start) * rate))
        with wave.open(str(destination), "wb") as writer:
            writer.setnchannels(reader.getnchannels())
            writer.setsampwidth(reader.getsampwidth())
            writer.setframerate(rate)
            writer.writeframes(frames)


def dictation_clips(prefixes: list[str]) -> list[dict]:
    database = sqlite3.connect(f"file:{DATABASE}?mode=ro", uri=True)
    clips = []
    for prefix in prefixes:
        row = database.execute("select id, transcription_text, audio_file_path from transcriptions where id like ?", (prefix + "%",)).fetchone()
        if row is None:
            raise SystemExit(f"No dictation recording starts with {prefix}")
        identifier, text, audio_path = row
        destination = CLIP_DIRECTORY / f"you-{identifier[:8]}.wav"
        seconds = _convert(Path(audio_path).expanduser(), destination)
        clips.append({"id": f"you-{identifier[:8]}", "kind": "you", "file": str(destination), "seconds": round(seconds, 1), "text": text.strip(), "source": "dictation"})
    return clips


def _system_audio_blocks(transcript: Path) -> list[tuple[float, float, str]]:
    """Blocks of speech from the system-audio track with their start time, the time the next block starts, and the text."""
    headers: list[tuple[float, str, list[str]]] = []
    for line in transcript.read_text(errors="replace").splitlines():
        match = HEADER.match(line)
        if match:
            headers.append((int(match.group(1)) * 60 + int(match.group(2)), match.group(3), []))
        elif headers and line.startswith("    ") and line.strip():
            headers[-1][2].append(line.strip())
    blocks = []
    for index, (start, track, lines) in enumerate(headers[:-1]):
        if track == "System Audio" and lines:
            blocks.append((float(start), float(headers[index + 1][0]), " ".join(lines)))
    return blocks


def room_clips(count: int) -> list[dict]:
    clips: list[dict] = []
    for meeting in sorted(MEETINGS.iterdir(), key=lambda path: path.stat().st_mtime, reverse=True):
        transcript = meeting / "transcript_interleaved.md"
        audio = meeting / "audio.wav"
        if not transcript.exists() or not audio.exists():
            continue
        for start, next_start, text in _system_audio_blocks(transcript):
            length = min(next_start - start, ROOM_MAXIMUM_SECONDS)
            if length < ROOM_MINIMUM_SECONDS or len(text.split()) < 12:
                continue
            identifier = f"room-{meeting.name[:8]}-{int(start)}"
            destination = CLIP_DIRECTORY / f"{identifier}.wav"
            _cut(audio, destination, start, start + length)
            clips.append({"id": identifier, "kind": "room", "file": str(destination), "seconds": round(length, 1), "text": text, "source": f"meeting {meeting.name[:8]}"})
            break
        if len(clips) >= count:
            break
    return clips


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dictation", default="", help="Comma-separated dictation transcript id prefixes")
    parser.add_argument("--meetings", type=int, default=0, help="How many room clips to cut from recent meetings")
    arguments = parser.parse_args()
    CLIP_DIRECTORY.mkdir(parents=True, exist_ok=True)
    clips = dictation_clips([item for item in arguments.dictation.split(",") if item]) + room_clips(arguments.meetings)
    MANIFEST_PATH.write_text(json.dumps(clips, indent=2, ensure_ascii=False))
    for clip in clips:
        print(f"{clip['id']:<24} {clip['kind']:<5} {clip['seconds']:>5}s  {len(clip['text'].split())} words")
    print(f"Manifest: {MANIFEST_PATH}")


if __name__ == "__main__":
    main()
