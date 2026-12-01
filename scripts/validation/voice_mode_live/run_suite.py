#!/usr/bin/env python3
"""Plays spoken sequences into an isolated Basil Validation session and checks what the Voice Mode window shows.

Start the session first, in its own terminal (it uses its own backend and home folder and never touches your normal Basil)::

    cd /Users/strattenwaldt/Desktop/BasilOpenSource && scripts/run-basil-validation.sh --session voice-pane

The session needs a local transcription model selected in its own preferences and Voice Mode's Ambient listening choice; `--prepare` checks the choice and selects it. Then::

    python3 scripts/validation/voice_mode_live/run_suite.py --session voice-pane --list
    python3 scripts/validation/voice_mode_live/run_suite.py --session voice-pane --prepare
    python3 scripts/validation/voice_mode_live/run_suite.py --session voice-pane --only chatter-then-question

The audio is synthesized with `say` and replayed through the app's validation capture fixture, so the real microphone is never opened. Basil's spoken replies still play through the Mac's speakers. Sequences marked consequential start a real agent task and only run with `--allow-consequential`. Results, screenshots and the session's listening log excerpt go to `local/voice-mode-live/<timestamp>/`.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

import ax
import build_audio
from scenarios import SEQUENCES, Sequence, by_sequence_id

REPO_ROOT = Path(__file__).resolve().parents[3]
POLL_SECONDS = 1.5
QUIET_SECONDS_TO_FINISH = 30.0
TAIL_AFTER_AUDIO_SECONDS = 150.0


def window_id() -> int | None:
    """The Voice Mode window's CoreGraphics id, found by owner and name, for a window-only screenshot."""
    import Quartz

    for info in Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionAll, Quartz.kCGNullWindowID):
        if info.get("kCGWindowOwnerName") == ax.PROCESS_NAME and info.get("kCGWindowName") == ax.WINDOW_NAME:
            return int(info["kCGWindowNumber"])
    return None


def screenshot(destination: Path) -> None:
    identifier = window_id()
    if identifier is not None:
        subprocess.run(["screencapture", "-x", "-o", "-l", str(identifier), str(destination)], check=False)


def listening_log_path(session: str) -> Path:
    return build_audio.session_root(session) / "home" / ".basil" / "data" / "voice_mode" / "shadow_log.jsonl"


def listening_log_since(session: str, since_epoch: float) -> list[dict]:
    """Entries the session's own listening log recorded after `since_epoch`. This proves the audio was heard and transcribed, so a 'never shown' check cannot pass for the wrong reason."""
    path = listening_log_path(session)
    if not path.exists():
        return []
    entries: list[dict] = []
    for line in path.read_text(errors="replace").splitlines():
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        stamp = entry.get("ts") or entry.get("timestamp") or entry.get("time")
        if isinstance(stamp, (int, float)) and stamp >= since_epoch - 1:
            entries.append(entry)
        elif isinstance(stamp, str):
            try:
                if datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp() >= since_epoch - 1:
                    entries.append(entry)
            except ValueError:
                entries.append(entry)
    return entries


def prepare() -> None:
    """Opens the window, opens the drawer, selects Ambient, and closes the drawer."""
    if not ax.window_exists():
        ax.open_window()
    if "Hide Settings" not in ax.button_names():
        ax.press("Settings")
        time.sleep(2)
    state = ax.radio_state("Ambient")
    if state is None:
        raise RuntimeError("The Ambient listening choice is not in the window")
    if state[1] != "1":
        ax.select_radio("Ambient")
        time.sleep(2)
        state = ax.radio_state("Ambient")
    blocked = [text for text in ax.texts() if text.startswith("Ambient is unavailable")]
    ax.press("Hide Settings")
    if blocked:
        raise RuntimeError(blocked[0])
    if state is None or state[1] != "1":
        raise RuntimeError("Ambient could not be selected")
    print("Ambient listening is selected and available.")


def run_sequence(sequence: Sequence, session: str, output: Path) -> dict:
    audio_path, audio_seconds = build_audio.build(sequence, session)
    if not ax.window_exists():
        ax.open_window()
    if "Hide Settings" in ax.button_names():
        ax.press("Hide Settings")
    if "Start Voice Mode" not in ax.button_names():
        raise RuntimeError("Voice Mode is already running; stop it first")
    baseline = set(ax.texts())
    started_epoch = time.time()
    if not ax.press("Start Voice Mode"):
        raise RuntimeError("Could not press Start Voice Mode")
    timeline: list[dict] = []
    seen: dict[str, float] = {}
    started = time.monotonic()
    last_new = started
    shots = {"early": False, "middle": False}
    while True:
        elapsed = time.monotonic() - started
        try:
            current = ax.texts()
        except RuntimeError:
            current = []
        fresh = [text for text in current if text not in seen and text not in baseline]
        for text in fresh:
            seen[text] = elapsed
            timeline.append({"t": round(elapsed, 1), "text": text})
            last_new = time.monotonic()
        if not shots["early"] and elapsed > 8:
            screenshot(output / f"{sequence.id}-early.png")
            shots["early"] = True
        if not shots["middle"] and elapsed > audio_seconds / 2:
            screenshot(output / f"{sequence.id}-middle.png")
            shots["middle"] = True
        audio_over = elapsed > audio_seconds
        if audio_over and (time.monotonic() - last_new > QUIET_SECONDS_TO_FINISH or elapsed > audio_seconds + TAIL_AFTER_AUDIO_SECONDS):
            break
        time.sleep(POLL_SECONDS)
    screenshot(output / f"{sequence.id}-end.png")
    stop_name = next((name for name in ax.button_names() if name.startswith("Stop")), None)
    if stop_name:
        ax.press(stop_name)
    build_audio.remove(session)
    visible = "\n".join(seen) + "\n" + "\n".join(baseline)
    failures: list[str] = []
    for pattern in sequence.must_show:
        if not re.search(pattern, "\n".join(seen), re.IGNORECASE):
            failures.append(f"expected to see /{pattern}/ but it never appeared")
    for pattern in sequence.must_not_show:
        match = re.search(pattern, visible, re.IGNORECASE)
        if match:
            failures.append(f"must never be visible but /{pattern}/ matched {match.group(0)!r}")
    log_entries = listening_log_since(session, started_epoch)
    if not log_entries:
        failures.append("the session's listening log recorded nothing, so it is not proven the audio was heard")
    return {
        "id": sequence.id,
        "description": sequence.description,
        "passed": not failures,
        "failures": failures,
        "audio_seconds": round(audio_seconds, 1),
        "audio_file": str(audio_path),
        "timeline": timeline,
        "listening_log": log_entries,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--session", default="voice-pane", help="Name of the running validation session")
    parser.add_argument("--only", help="Comma-separated sequence ids to run")
    parser.add_argument("--list", action="store_true", help="List the sequences and exit")
    parser.add_argument("--prepare", action="store_true", help="Select Ambient listening in the window and exit")
    parser.add_argument("--allow-consequential", action="store_true", help="Also run sequences that start a real agent task")
    arguments = parser.parse_args()
    if arguments.list:
        for sequence in SEQUENCES:
            flag = " [consequential]" if sequence.consequential else ""
            print(f"{sequence.id}{flag}: {sequence.description}")
            for step in sequence.steps:
                print(f"    {'USER' if step.addressed else 'ROOM'} ({step.voice}): {step.text}")
        return 0
    if arguments.prepare:
        prepare()
        return 0
    chosen = [by_sequence_id(item) for item in arguments.only.split(",")] if arguments.only else list(SEQUENCES)
    skipped = [sequence.id for sequence in chosen if sequence.consequential and not arguments.allow_consequential]
    chosen = [sequence for sequence in chosen if sequence.id not in skipped]
    output = REPO_ROOT / "local" / "voice-mode-live" / datetime.now().strftime("%Y%m%d-%H%M%S")
    output.mkdir(parents=True, exist_ok=True)
    results = []
    for sequence in chosen:
        print(f"== {sequence.id}", flush=True)
        result = run_sequence(sequence, arguments.session, output)
        (output / f"{sequence.id}.json").write_text(json.dumps(result, indent=2))
        print(("PASS " if result["passed"] else "FAIL ") + sequence.id + "".join(f"\n   - {failure}" for failure in result["failures"]), flush=True)
        results.append(result)
    for identifier in skipped:
        print(f"SKIPPED {identifier} (consequential; pass --allow-consequential)")
    print(f"Results: {output}")
    return 0 if all(result["passed"] for result in results) else 1


if __name__ == "__main__":
    sys.exit(main())
