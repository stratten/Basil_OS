"""Notices a request for depth, such as a detailed breakdown or a full report, so the orchestrator is told in its context that this is work for an agent task rather than a quick lookup. Like the reference cue, it only adds a hint for the model to weigh and never decides anything itself."""

from __future__ import annotations

import re

_DEPTH_CUES = re.compile(
    r"\b(detailed|in[- ]depth|deep dive|breakdown|break (it )?down|thorough(ly)?|comprehensive(ly)?|analy[sz]e|analysis|"
    r"(full|complete|proper) (report|analysis|summary|write[- ]?up|document)|write[- ]?up|report on|put together (a|an|the) (report|document|summary))\b",
    re.IGNORECASE,
)

DEPTH_HINT = (
    "The user is asking for depth, which is too much for a quick lookup. Make start_agent_task your first call. Then say, in up to three short sentences, "
    "what you noticed, that you handed it to an agent to put together properly and why, and offer a high-level summary in the meantime or something else."
)


def has_depth_cue(utterance: str) -> bool:
    return bool(_DEPTH_CUES.search(utterance or ""))


def depth_hint(utterance: str) -> str:
    """The hint line for this utterance, or an empty string when it does not ask for depth."""
    return DEPTH_HINT if has_depth_cue(utterance) else ""
