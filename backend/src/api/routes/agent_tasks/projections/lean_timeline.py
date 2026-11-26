"""The part of a run's execution timeline that the result window needs before anyone opens that run's activity.

A long task chain stores tens of megabytes of step notes and tool results, and almost nobody opens them. The entries kept here are the ones the window reads without the full list: the decisions and commands the person was shown, the final summary, and the artifacts a run produced. Everything else loads when the person opens that run's activity.
"""

from typing import Any, Dict, List, Mapping, Optional

LEAN_DETAIL_KINDS = frozenset({"user_interaction", "final_summary", "artifact"})

# The newest turns of a chain keep their whole timeline, because the window shows them expanded and badged by default.
FULL_TIMELINE_TURN_COUNT = 3

# Legacy runs recorded a question to the person as a plain request_user_input tool call instead of a user_interaction entry.
_LEGACY_INTERACTION_TOOL = "request_user_input"


def _metadata(entry: Mapping[str, Any]) -> Mapping[str, Any]:
    metadata = entry.get("metadata")
    return metadata if isinstance(metadata, dict) else {}


def is_lean_timeline_entry(entry: Any) -> bool:
    """True when the window needs this entry even while the run's activity is closed."""
    if not isinstance(entry, dict):
        return False
    detail_kind = entry.get("detail_kind")
    if detail_kind in LEAN_DETAIL_KINDS or entry.get("type") == "artifact":
        return True
    metadata = _metadata(entry)
    if isinstance(metadata.get("artifact"), dict):
        return True
    return detail_kind == "tool_input" and metadata.get("tool_name") == _LEGACY_INTERACTION_TOOL


def lean_execution_timeline(timeline: Optional[List[Dict[str, Any]]]) -> Optional[List[Dict[str, Any]]]:
    """The entries of `timeline` the window needs up front, in their original order; None stays None."""
    if timeline is None:
        return None
    return [entry for entry in timeline if is_lean_timeline_entry(entry)]
