"""Keep the times an analysis cites inside the transcript it was made from.

A model sometimes cites a time past the end of the transcript. The finding itself is still worth keeping, so the citation is repaired and logged instead of failing the whole analysis: a required ``timestamp`` is moved to the nearest end of the transcript, and an optional ``source_timestamp`` is dropped, because the verbatim ``source_context`` beside it is the real evidence.
"""

from __future__ import annotations

import logging
import math
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

REQUIRED_TIMESTAMP_KEY = "timestamp"
OPTIONAL_TIMESTAMP_KEY = "source_timestamp"


def transcript_end_seconds(transcript: Dict[str, Any]) -> float:
    """The latest start or end time of any segment, which is as far as an analysis may cite."""
    return max(
        (
            max(float(segment.get("start", 0.0)), float(segment.get("end", 0.0)))
            for segment in transcript.get("segments", [])
        ),
        default=0.0,
    )


def repair_analysis_timestamps(result: Any, transcript: Dict[str, Any]) -> int:
    """Repair, in place, every cited time outside ``0..end of transcript``. Returns how many were repaired."""
    maximum_timestamp = transcript_end_seconds(transcript)
    repaired: List[str] = []

    def replacement(key: str, timestamp: float) -> Optional[float]:
        if key == OPTIONAL_TIMESTAMP_KEY:
            return None
        if not math.isfinite(timestamp):
            return 0.0
        return min(max(timestamp, 0.0), maximum_timestamp)

    def is_out_of_range(timestamp: float) -> bool:
        return not math.isfinite(timestamp) or timestamp < 0.0 or timestamp > maximum_timestamp

    def visit_field(container: Any, key: str, item: Any, path: str) -> None:
        if key in (REQUIRED_TIMESTAMP_KEY, OPTIONAL_TIMESTAMP_KEY) and item is not None:
            try:
                timestamp = float(item)
            except (TypeError, ValueError):
                timestamp = float("nan")
            if is_out_of_range(timestamp):
                repaired.append(f"{path} {item!r}")
                new_value = replacement(key, timestamp)
                if isinstance(container, dict):
                    container[key] = new_value
                else:
                    setattr(container, key, new_value)
                return
        visit(item, path)

    def visit(value: Any, path: str) -> None:
        if isinstance(value, list):
            for index, item in enumerate(value):
                visit(item, f"{path}[{index}]")
        elif isinstance(value, dict):
            for key, item in list(value.items()):
                visit_field(value, key, item, f"{path}.{key}")
        elif hasattr(value, "model_fields"):
            for key in type(value).model_fields:
                visit_field(value, key, getattr(value, key, None), f"{path}.{key}")

    visit(result, "result")
    if repaired:
        logger.warning(
            "Repaired %d analysis timestamp(s) outside the transcript range 0.0-%s seconds (first: %s)",
            len(repaired), maximum_timestamp, repaired[0],
        )
    return len(repaired)
