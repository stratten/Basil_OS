#!/usr/bin/env python3
"""Plays the owner's own recorded clips into the owner's running Basil backend over the Voice Mode WebSocket.

The native app is only a bridge that streams 16 kHz mono 16-bit audio to `ws://127.0.0.1:<port>/voice-mode/ws?client=native&mode=session`. This script speaks the same wire protocol, so the live backend, database, models, voiceprint and settings do the real work and the open Voice Mode window shows the conversation from the shared event bus. The microphone and speakers are not used; the backend's spoken replies come back to this script, which acknowledges them the way the app does.

The backend token is read from the owner's private credentials file, read-only, and is never printed, logged or written anywhere. Run `select_clips.py` first. Subcommands: `status` prints what a run would touch, and `run` plays one named sequence. A run switches Voice Mode to ambient listening and restores the previous entry mode in a `finally` block.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
import time
import urllib.request
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import websockets

REPO_ROOT = Path(__file__).resolve().parents[3]
MANIFEST_PATH = REPO_ROOT / "local" / "voice-mode-live" / "clips" / "manifest.json"
CREDENTIALS_PATH = Path.home() / ".basil" / "runtime" / "backend_credentials.json"
FRAME_SAMPLES = 1280
SAMPLE_RATE = 16_000
FRAME_SECONDS = FRAME_SAMPLES / SAMPLE_RATE
CLIENT_AUDIO_TAG = b"\x01"
SERVER_SAMPLE_RATE = 24_000
QUIET_SECONDS_TO_FINISH = 25.0
MAXIMUM_TASK_STARTS = 1


@dataclass(frozen=True)
class Step:
    clip: str
    gap_after_seconds: float


@dataclass(frozen=True)
class Sequence:
    id: str
    description: str
    steps: tuple[Step, ...]
    consequential: bool = False


SEQUENCES = (
    Sequence(
        "real-ambient-mix",
        "Real dictation clips in the owner's voice mixed with real clips of other people from meetings. Read-only requests only.",
        (
            Step("room-F97E1711-66", 8.0),
            Step("you-cd232218", 40.0),
            Step("room-21C781B4-10", 8.0),
            Step("you-b7393aaf", 40.0),
            Step("you-58492165", 40.0),
            Step("room-ADB978DD-38", 8.0),
        ),
    ),
    Sequence(
        "real-ambient-requests",
        "Real recordings of the owner asking read-only questions, mixed with real clips of other people from meetings.",
        (
            Step("room-F97E1711-66", 8.0),
            Step("you-ee16e78a", 45.0),
            Step("room-21C781B4-10", 8.0),
            Step("you-c3ecc6e5", 40.0),
            Step("you-b5c5e503", 40.0),
            Step("room-ADB978DD-38", 8.0),
        ),
    ),
)


def host_token() -> str:
    """Reads the host token read-only. The credential store is deliberately not used, because loading it can rewrite the file."""
    data = json.loads(CREDENTIALS_PATH.read_text())
    return str(data["host_token"])


class Backend:
    def __init__(self, port: int) -> None:
        self.port = port
        self._token = host_token()

    def request(self, method: str, path: str, body: Optional[dict] = None) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method, headers={"X-Basil-Token": self._token, "Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read() or b"{}")

    def websocket_headers(self) -> dict[str, str]:
        return {"X-Basil-Token": self._token}


def load_clips() -> dict[str, dict]:
    return {clip["id"]: clip for clip in json.loads(MANIFEST_PATH.read_text())}


def read_pcm(path: str) -> bytes:
    with wave.open(path, "rb") as reader:
        if reader.getframerate() != SAMPLE_RATE or reader.getnchannels() != 1 or reader.getsampwidth() != 2:
            raise RuntimeError(f"{path} is not 16 kHz mono 16-bit")
        return reader.readframes(reader.getnframes())


def words(text: str) -> set[str]:
    return set(re.findall(r"[a-z0-9']+", text.lower()))


def overlap(expected: str, seen: str) -> float:
    wanted = words(expected)
    return len(wanted & words(seen)) / len(wanted) if wanted else 0.0


def print_status(backend: Backend) -> dict:
    status = backend.request("GET", "/voice-mode/status")
    settings = status["settings"]
    summary = {
        "session_active": status["session_active"],
        "enrolled": status["enrolled"],
        "entry_mode": settings["entry_mode"],
        "enabled": settings["enabled"],
        "listening_model": settings["listening_model"] or "Automatic",
        "orchestrator_model": settings["orchestrator_model"] or "Automatic",
        "ambient_allowed": status["capabilities"]["ambient_allowed"],
        "ambient_blockers": status["capabilities"]["ambient_blockers"],
    }
    print(json.dumps(summary, indent=2))
    return summary


class Run:
    """One WebSocket session: streams the audio in real time, acknowledges the backend's speech like the app does, and records every event."""

    def __init__(self, backend: Backend, clips: dict[str, dict], sequence: Sequence) -> None:
        self.backend = backend
        self.clips = clips
        self.sequence = sequence
        self.started = time.monotonic()
        self.events: list[dict] = []
        self.last_activity = time.monotonic()
        self.speech: dict[int, dict] = {}
        self.task_starts = 0
        self.aborted: Optional[str] = None
        self.sending_done = False

    def elapsed(self) -> float:
        return round(time.monotonic() - self.started, 1)

    def record(self, kind: str, payload: dict) -> None:
        self.events.append({"t": self.elapsed(), "kind": kind, **payload})
        self.last_activity = time.monotonic()

    async def send_json(self, socket, message: dict) -> None:
        await socket.send(json.dumps(message))

    async def receive(self, socket) -> None:
        async for message in socket:
            if isinstance(message, bytes):
                if len(message) > 5 and message[0] == 2:
                    identifier = int.from_bytes(message[1:5], "little")
                    entry = self.speech.setdefault(identifier, {"samples": 0, "first": time.monotonic()})
                    entry["samples"] += (len(message) - 5) // 2
                    self.last_activity = time.monotonic()
                continue
            event = json.loads(message)
            kind = str(event.get("type"))
            self.record(kind, {key: value for key, value in event.items() if key != "type"})
            if kind == "speech_start":
                identifier = int(event["speech_id"])
                self.speech.setdefault(identifier, {"samples": 0, "first": time.monotonic()})
                await self.send_json(socket, {"type": "playback_started", "speech_id": identifier})
            elif kind == "speech_end":
                asyncio.ensure_future(self.finish_playback(socket, int(event["speech_id"])))
            elif kind == "stop_playback":
                for identifier in list(self.speech):
                    await self.send_json(socket, {"type": "playback_idle", "speech_id": identifier})
                self.speech.clear()

    async def finish_playback(self, socket, identifier: int) -> None:
        entry = self.speech.get(identifier)
        if entry is not None:
            remaining = entry["first"] + entry["samples"] / SERVER_SAMPLE_RATE - time.monotonic()
            if remaining > 0:
                await asyncio.sleep(remaining)
        self.speech.pop(identifier, None)
        try:
            await self.send_json(socket, {"type": "playback_idle", "speech_id": identifier})
        except websockets.ConnectionClosed:
            pass

    async def stream(self, socket) -> None:
        silence = CLIENT_AUDIO_TAG + b"\x00" * (FRAME_SAMPLES * 2)
        start = time.monotonic()
        sent = 0

        async def pace(frame: bytes) -> None:
            nonlocal sent
            await socket.send(frame)
            sent += 1
            await asyncio.sleep(max(0.0, start + sent * FRAME_SECONDS - time.monotonic()))

        for _ in range(int(3 / FRAME_SECONDS)):
            await pace(silence)
        for step in self.sequence.steps:
            pcm = read_pcm(self.clips[step.clip]["file"])
            self.record("clip_start", {"clip": step.clip, "kind": self.clips[step.clip]["kind"]})
            frame_bytes = FRAME_SAMPLES * 2
            for offset in range(0, len(pcm), frame_bytes):
                chunk = pcm[offset : offset + frame_bytes]
                await pace(CLIENT_AUDIO_TAG + chunk + b"\x00" * (frame_bytes - len(chunk)))
                if self.aborted:
                    return
            for _ in range(int(step.gap_after_seconds / FRAME_SECONDS)):
                await pace(silence)
                if self.aborted:
                    return
        self.sending_done = True
        while time.monotonic() - self.last_activity < QUIET_SECONDS_TO_FINISH and not self.aborted:
            await pace(silence)

    async def watch(self) -> list[dict]:
        """Polls the live snapshot so the feed is captured while the session is open, and stops the run if more than the authorized number of tasks start."""
        snapshots: list[dict] = []
        while not self.aborted and not (self.sending_done and time.monotonic() - self.last_activity >= QUIET_SECONDS_TO_FINISH):
            await asyncio.sleep(3)
            try:
                live = await asyncio.get_running_loop().run_in_executor(None, lambda: self.backend.request("GET", "/voice-mode/live"))
            except Exception:
                continue
            snapshots.append({"t": self.elapsed(), "live": live})
            self.task_starts = sum(1 for action in live.get("actions", []) if action.get("task_id"))
            if self.task_starts > MAXIMUM_TASK_STARTS:
                self.aborted = f"{self.task_starts} agent tasks started, more than the {MAXIMUM_TASK_STARTS} authorized"
        return snapshots

    async def run(self) -> dict:
        url = f"ws://127.0.0.1:{self.backend.port}/voice-mode/ws?client=native&mode=session"
        async with websockets.connect(url, additional_headers=self.backend.websocket_headers(), max_size=None) as socket:
            await self.send_json(socket, {"type": "hello", "protocol": 1, "output_route": "headphones"})
            receiver = asyncio.ensure_future(self.receive(socket))
            ready_deadline = time.monotonic() + 120
            while not any(event["kind"] == "ready" for event in self.events):
                if time.monotonic() > ready_deadline or receiver.done():
                    raise RuntimeError("The backend never sent ready")
                await asyncio.sleep(0.5)
            watcher = asyncio.ensure_future(self.watch())
            await self.stream(socket)
            snapshots = await watcher
            await self.send_json(socket, {"type": "stop"})
            await asyncio.sleep(2)
            receiver.cancel()
        return {"events": self.events, "snapshots": snapshots, "aborted": self.aborted}


def evaluate(sequence: Sequence, clips: dict[str, dict], result: dict) -> list[str]:
    """Checks the final transcript against ground truth: every owner clip appears and gets a reply, and no room clip appears."""
    failures: list[str] = []
    # The session is closed by the time the last snapshot is taken, so judge the fullest snapshot taken while it was open.
    fullest = max((item["live"] for item in result["snapshots"]), key=lambda live: len(live.get("transcript", [])), default={})
    lines = fullest.get("transcript", [])
    user_lines = [line["text"] for line in lines if line["role"] == "user"]
    reply_lines = [line["text"] for line in lines if line["role"] != "user"]
    for step in sequence.steps:
        clip = clips[step.clip]
        best = max((overlap(clip["text"], line) for line in user_lines), default=0.0)
        if clip["kind"] == "you" and best < 0.6:
            failures.append(f"{clip['id']}: the owner's clip never appeared as a user line (best word overlap {best:.2f})")
        if clip["kind"] == "room" and best >= 0.4:
            failures.append(f"{clip['id']}: room speech appeared on screen as a user line (word overlap {best:.2f})")
    owner_clips = sum(1 for step in sequence.steps if clips[step.clip]["kind"] == "you")
    if len(reply_lines) < owner_clips:
        failures.append(f"expected a reply for each of {owner_clips} owner clips but saw {len(reply_lines)}")
    if result["aborted"]:
        failures.append(f"aborted: {result['aborted']}")
    return failures


async def run_sequence(backend: Backend, sequence: Sequence, output: Path) -> int:
    clips = load_clips()
    summary = print_status(backend)
    if summary["session_active"]:
        print("A Voice Mode session is already active; not touching it.")
        return 2
    if not summary["ambient_allowed"]:
        print(f"Ambient listening is blocked ({summary['ambient_blockers']}); not changing any other setting.")
        return 2
    original_mode = summary["entry_mode"]
    try:
        if original_mode != "ambient":
            backend.request("PUT", "/voice-mode/settings", {"entry_mode": "ambient"})
        result = await Run(backend, clips, sequence).run()
    finally:
        if original_mode != "ambient":
            backend.request("PUT", "/voice-mode/settings", {"entry_mode": original_mode})
        restored = backend.request("GET", "/voice-mode/status")["settings"]["entry_mode"]
        print(f"Entry mode restored to {restored} (was {original_mode}).")
    failures = evaluate(sequence, clips, result)
    output.mkdir(parents=True, exist_ok=True)
    (output / f"{sequence.id}.json").write_text(json.dumps({"id": sequence.id, "passed": not failures, "failures": failures, **result}, indent=2, ensure_ascii=False))
    print(("PASS " if not failures else "FAIL ") + sequence.id + "".join(f"\n   - {failure}" for failure in failures))
    return 0 if not failures else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["status", "run"])
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--sequence", default="real-ambient-mix")
    arguments = parser.parse_args()
    backend = Backend(arguments.port)
    if arguments.command == "status":
        print_status(backend)
        return 0
    sequence = next(item for item in SEQUENCES if item.id == arguments.sequence)
    output = REPO_ROOT / "local" / "voice-mode-live" / time.strftime("direct-%Y%m%d-%H%M%S")
    return asyncio.run(run_sequence(backend, sequence, output))


if __name__ == "__main__":
    sys.exit(main())
