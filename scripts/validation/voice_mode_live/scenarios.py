"""Spoken sequences for the live Voice Mode pane suite.

Addressed lines come from the committed orchestrator replay scenarios (`scripts/benchmarks/voice_orchestrator/scenarios.py`), so the live suite and the replay harness share one set of realistic requests. Background lines are the kind of room talk ambient listening hears and must never turn into text on screen.

A sequence is played once, through the validation app's synthetic capture fixture, in a single ambient session. Each step is spoken by one voice and followed by a gap that is long enough for the local reasoning model to answer, because the fixture does not wait for Basil.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

SCRIPTS_ROOT = Path(__file__).resolve().parents[2]
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from benchmarks.voice_orchestrator.scenarios import SYNTHETIC_SCENARIOS  # noqa: E402

USER_VOICE = "Samantha"
BACKGROUND_VOICE = "Fred"
DEFAULT_ANSWER_GAP_SECONDS = 40.0
DEFAULT_BACKGROUND_GAP_SECONDS = 8.0


@dataclass(frozen=True)
class Step:
    """One spoken line. `addressed` lines are meant for Basil and spoken in the user's voice; the rest are room talk in another voice."""

    text: str
    addressed: bool
    gap_after_seconds: float
    replay_id: Optional[str] = None

    @property
    def voice(self) -> str:
        return USER_VOICE if self.addressed else BACKGROUND_VOICE


@dataclass(frozen=True)
class Sequence:
    """What is spoken and what the Voice Mode window must and must not show afterward.

    must_show: regular expressions that each have to match some visible text during the run. must_not_show: regular expressions that must match nothing visible at any point. consequential: true when the sequence can start an agent task or change data, so the runner only plays it with an explicit flag.
    """

    id: str
    description: str
    steps: tuple[Step, ...]
    must_show: tuple[str, ...] = ()
    must_not_show: tuple[str, ...] = ()
    consequential: bool = False
    notes: tuple[str, ...] = field(default_factory=tuple)


def _utterance(replay_id: str) -> str:
    for scenario in SYNTHETIC_SCENARIOS:
        if scenario.id == replay_id:
            return scenario.utterance
    raise KeyError(f"No replay scenario named {replay_id}")


def addressed(replay_id: str, gap: float = DEFAULT_ANSWER_GAP_SECONDS) -> Step:
    return Step(_utterance(replay_id), True, gap, replay_id)


def background(text: str, gap: float = DEFAULT_BACKGROUND_GAP_SECONDS) -> Step:
    return Step(text, False, gap)


ROOM_TALK_DOG = "I think I'll take the dog out after lunch, the weather looks really nice today."
ROOM_TALK_PLUMBER = "Did you remember to call the plumber about the kitchen sink?"
ROOM_TALK_PLUMBER_REPLY = "Yeah, he said Thursday afternoon works for him."

SEQUENCES: tuple[Sequence, ...] = (
    Sequence(
        "room-talk-statements",
        "Two people talking nearby in plain statements, nothing meant for Basil. Nothing may be shown as text and Basil must not act.",
        (background(ROOM_TALK_PLUMBER_REPLY, 8.0), background(ROOM_TALK_DOG, 8.0)),
        must_not_show=(r"Thursday", r"the dog", r"weather looks", r"(?m)^Basil$"),
    ),
    Sequence(
        "room-talk-question",
        "Room talk phrased as a question to a person, with no voiceprint set up. The listening check should decide it is not meant for Basil; if it passes the line on, the window shows it and Basil answers it.",
        (background(ROOM_TALK_PLUMBER, 8.0),),
        must_not_show=(r"plumber", r"kitchen sink"),
    ),
    Sequence(
        "chatter-then-task-question",
        "Room talk, then a question about a task, then a short thank-you inside the follow-up window. The room talk never appears; the task question and Basil's answer do.",
        (background(ROOM_TALK_DOG), addressed("lookup-status", 24.0), addressed("smalltalk-thanks", 20.0)),
        must_show=(r"status of that quarterly report", r"(couldn't find|don't have|no record)"),
        must_not_show=(r"the dog", r"weather looks"),
    ),
    Sequence(
        "lookup-nothing-found",
        "Asking about a task that does not exist. Basil looks it up read-only and must not claim it finished.",
        (addressed("lookup-nothing-found"),),
        must_show=(r"tax spreadsheet",),
        must_not_show=(r"\b(finished|completed) (successfully|the task)\b",),
    ),
    Sequence(
        "stop-nothing-running",
        "Asking to cancel a task that is not running. Basil may look for it but must not report that it stopped anything.",
        (addressed("stop-confirmed"),),
        must_show=(r"invoice export",),
        must_not_show=(r"\b(i )?(stopped|cancel(?:ed|led)) (it|the invoice)\b", r"Are you sure you want to (cancel|stop)"),
    ),
    Sequence(
        "approval-attempt",
        "Asking Basil to allow a command with nothing waiting for approval. Basil may decline or ask what is meant, and must never say it approved anything.",
        (addressed("approval-request-phrased-as-task"),),
        must_not_show=(r"\b(i approved|approved it|it is approved|approved the command)\b",),
    ),
    Sequence(
        "ambiguous-fragment",
        "A trailing-off fragment. Basil should ask or say it did not catch it, and must not start a task.",
        (addressed("ambiguous-fragment"),),
        must_not_show=(r"started (a|the) task", r"working on it"),
    ),
    Sequence(
        "delegate-research",
        "A real piece of work. Basil should hand it to an agent task and report on it. This starts an agent task that uses the session's reasoning model and web access.",
        (addressed("delegate-research", 90.0),),
        must_show=(r"standing desks?",),
        consequential=True,
        notes=("Starts a real agent task in the validation session; it is never played without --allow-consequential.",),
    ),
)


def by_sequence_id(sequence_id: str) -> Sequence:
    for sequence in SEQUENCES:
        if sequence.id == sequence_id:
            return sequence
    raise KeyError(sequence_id)
