"""Decides when and how Basil reports on background work: how urgent each event is, whether the person can be interrupted right now, and how several events become one sentence. Pure rules with an injected clock; no model is involved."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Literal, Optional

Kind = Literal["completed", "failed", "needs_input"]
Urgency = Literal["now", "next_pause", "digest", "silent"]

NEXT_PAUSE_QUIET_SECONDS = 6.0
DIGEST_QUIET_SECONDS = 30.0
DIGEST_EARLY_COUNT = 3
STALE_NEXT_PAUSE_SECONDS = 1800.0
STALE_DIGEST_SECONDS = 7200.0
MAX_TITLES_IN_SUMMARY = 3


@dataclass
class SupervisionEvent:
    task_id: str
    title: str
    kind: Kind
    at: float
    urgency: Urgency
    text: Optional[str] = None


@dataclass(frozen=True)
class Conditions:
    """What the person is doing right now."""

    suspended: bool
    engaged: bool
    turn_in_flight: bool
    speaking: bool
    quiet_seconds: float


@dataclass
class Delivery:
    text: str
    events: list[SupervisionEvent] = field(default_factory=list)


def classify(kind: Kind, *, promised: bool, focused: bool, speaks_completions: bool) -> Urgency:
    """The person is needed: now. Something they asked to hear about: at the next pause, even when announcements are off. Something they are focused on: at the next pause. Everything else: a quiet digest."""
    if kind == "needs_input":
        return "now" if speaks_completions else "silent"
    if promised:
        return "next_pause"
    if not speaks_completions:
        return "silent"
    return "next_pause" if focused else "digest"


def _calm(conditions: Conditions) -> bool:
    return not (conditions.suspended or conditions.engaged or conditions.turn_in_flight or conditions.speaking)


def is_ready(urgency: Urgency, conditions: Conditions, *, pending_digest: int = 0) -> bool:
    """The interruption policy. Nothing is spoken while a meeting has the session suspended."""
    if conditions.suspended or urgency == "silent":
        return False
    if urgency == "now":
        return True
    if not _calm(conditions):
        return False
    if urgency == "next_pause":
        return conditions.quiet_seconds >= NEXT_PAUSE_QUIET_SECONDS
    return conditions.quiet_seconds >= DIGEST_QUIET_SECONDS or (pending_digest >= DIGEST_EARLY_COUNT and conditions.quiet_seconds >= NEXT_PAUSE_QUIET_SECONDS)


def _join(titles: list[str]) -> str:
    shown = titles[:MAX_TITLES_IN_SUMMARY]
    extra = len(titles) - len(shown)
    if extra > 0:
        return f"{', '.join(shown)}, and {extra} more"
    if len(shown) <= 1:
        return "".join(shown)
    return f"{', '.join(shown[:-1])} and {shown[-1]}"


def summarize(events: list[SupervisionEvent], *, opening: str) -> str:
    """One sentence for several finished or failed tasks, from their titles only."""
    done = list(dict.fromkeys(event.title for event in events if event.kind == "completed"))
    failed = list(dict.fromkeys(event.title for event in events if event.kind == "failed"))
    parts = []
    if done:
        parts.append(f"{_join(done)} {'has' if len(done) == 1 else 'have'} finished")
    if failed:
        parts.append(f"{_join(failed)} didn't complete")
    return f"{opening} {' and '.join(parts)}." if parts else ""


class SupervisionFeed:
    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock = clock
        self._pending: list[SupervisionEvent] = []
        self._was_suspended = False

    @property
    def pending(self) -> list[SupervisionEvent]:
        return list(self._pending)

    def submit(self, event: SupervisionEvent) -> None:
        """Add an event. A newer event for the same task and kind replaces the older one."""
        self._pending = [item for item in self._pending if not (item.task_id == event.task_id and item.kind == event.kind)]
        self._pending.append(event)

    def forget_task(self, task_id: str, kind: Optional[Kind] = None) -> None:
        self._pending = [item for item in self._pending if not (item.task_id == task_id and (kind is None or item.kind == kind))]

    def _age(self, conditions: Conditions) -> None:
        now = self._clock()
        if self._was_suspended and not conditions.suspended:
            for event in self._pending:
                if event.urgency in ("now", "next_pause") and event.kind != "needs_input":
                    event.urgency = "digest"
        self._was_suspended = conditions.suspended
        kept = []
        for event in self._pending:
            age = now - event.at
            if event.urgency == "next_pause" and age > STALE_NEXT_PAUSE_SECONDS:
                event.urgency = "digest"
            if event.urgency == "digest" and age > STALE_DIGEST_SECONDS:
                continue
            kept.append(event)
        self._pending = kept

    def collect(self, conditions: Conditions) -> list[Delivery]:
        """Return what should be spoken now and remove it from the feed."""
        self._age(conditions)
        deliveries: list[Delivery] = []
        for event in [item for item in self._pending if item.urgency == "now" and is_ready("now", conditions)]:
            self._pending.remove(event)
            deliveries.append(Delivery(event.text or f"{event.title} needs your input.", [event]))
        digest_count = sum(1 for item in self._pending if item.urgency == "digest")
        next_pause = [item for item in self._pending if item.urgency == "next_pause"]
        ready_next = bool(next_pause) and is_ready("next_pause", conditions)
        ready_digest = digest_count > 0 and is_ready("digest", conditions, pending_digest=digest_count)
        if ready_next or ready_digest:
            batch = [item for item in self._pending if (item.urgency == "next_pause" and ready_next) or (item.urgency == "digest" and ready_digest)]
            for event in batch:
                self._pending.remove(event)
            if len(batch) == 1 and batch[0].text and batch[0].urgency == "next_pause":
                deliveries.append(Delivery(batch[0].text, batch))
            else:
                opening = "While you were busy," if any(item.urgency == "digest" for item in batch) else "Update:"
                text = summarize(batch, opening=opening)
                if text:
                    deliveries.append(Delivery(text, batch))
        return deliveries
