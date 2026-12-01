"""Resolves vague references to earlier work ("that thing we were working on yesterday") without asking the small model to search well. Pure ranking over a pool of recent tasks."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

MAX_MATCHES = 3
MAX_POOL = 80

_CUES = re.compile(
    r"\b(that (thing|one|task|report|doc|document|project|file)|the one (we|you|i|from|with|about)|we were|we did|we made|i was (working|doing)|from (before|earlier|yesterday|last|the other)"
    r"|earlier|before|yesterday|last (night|week|month|time)|the other day|this morning|a while ago|the other week)\b",
    re.IGNORECASE,
)
_STOPWORDS = frozenset(
    "the a an and or of to in on at for with from about that this those these it its is are was were be been being do does did done have has had can could would should will "
    "i me my we us our you your they them what which who how when where why please just then there here some any all one thing things stuff working work worked doing "
    "pull up bring open show find get look see tell give let back go going went made make before earlier yesterday today last night week month time ago other day morning "
    "again like kind sort remember recall mean meant talking talked".split()
)


@dataclass(frozen=True)
class Match:
    task_id: str
    title: str
    status: str
    when: str


def has_reference_cue(utterance: str) -> bool:
    return bool(_CUES.search(utterance or ""))


def _local_midnight(moment: datetime) -> datetime:
    return moment.replace(hour=0, minute=0, second=0, microsecond=0)


def time_window(utterance: str, now: datetime) -> Optional[tuple[datetime, datetime]]:
    """The span the person pointed at, in local time, or None when they gave no time."""
    text = (utterance or "").lower()
    today = _local_midnight(now)
    yesterday = today - timedelta(days=1)
    if "last night" in text:
        return yesterday + timedelta(hours=17), today + timedelta(hours=6)
    if "yesterday" in text:
        return yesterday, today
    if "this morning" in text:
        return today, today + timedelta(hours=12)
    if "the other day" in text:
        return today - timedelta(days=6), today
    if "last week" in text or "the other week" in text:
        return today - timedelta(days=14), now
    if "last month" in text:
        return today - timedelta(days=62), now
    return None


def _words(text: str) -> set[str]:
    found = set()
    for word in re.findall(r"[a-z0-9]+", (text or "").lower()):
        if len(word) < 3 or word in _STOPWORDS:
            continue
        found.add(word[:-1] if len(word) > 3 and word.endswith("s") else word)
    return found


def _as_local(value: Any) -> Optional[datetime]:
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, datetime):
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone()


def describe_when(moment: Optional[datetime], now: datetime) -> str:
    if moment is None:
        return "at an unknown time"
    days = (_local_midnight(now) - _local_midnight(moment)).days
    if days <= 0:
        return "today"
    if days == 1:
        return "yesterday"
    return f"{days} days ago"


def rank_matches(utterance: str, pool: list[dict], now: datetime) -> list[Match]:
    """Up to three tasks the person probably means, best first. Each pool row has id, title, request, preview, status and when (a datetime or ISO text)."""
    window = time_window(utterance, now)
    wanted = _words(utterance)
    rows = []
    for row in pool[:MAX_POOL]:
        moment = _as_local(row.get("when"))
        in_window = window is not None and moment is not None and window[0] <= moment < window[1]
        points = 3 * len(wanted & _words(row.get("title", ""))) + 2 * len(wanted & _words(row.get("request", ""))) + len(wanted & _words(row.get("preview", "")))
        rows.append((row, moment, in_window, points))
    in_span = [item for item in rows if item[2]]
    scored = [item for item in (in_span or rows) if item[3] > 0]
    if wanted and scored:
        rows = scored
    elif in_span:
        rows = in_span
    elif wanted or window is not None:
        rows = []
    epoch = datetime.min.replace(tzinfo=timezone.utc)
    rows.sort(key=lambda item: (item[3], item[1] or epoch), reverse=True)
    return [Match(str(row["id"]), str(row.get("title") or "an untitled task"), str(row.get("status") or ""), describe_when(moment, now)) for row, moment, _, _ in rows[:MAX_MATCHES]]


def render_matches(matches: list[Match]) -> str:
    if not matches:
        return ""
    lines = ["Possible matches for what the user is referring to, best first. They are guesses from the words and time the user used:"]
    lines.extend(f"- {match.title} [{match.status}] (task id {match.task_id}), last active {match.when}" for match in matches)
    return "\n".join(lines)
