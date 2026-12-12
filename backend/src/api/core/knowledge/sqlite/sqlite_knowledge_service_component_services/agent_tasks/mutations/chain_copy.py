"""Keeps the copy of a chain's earlier turns out of the stored ``accumulated_artifacts``.

A follow-up used to store every earlier turn, with its full result, in its own ``accumulated_artifacts``. Those copies repeat what the earlier turns' own rows already hold, and a chain's storage grew with the square of its length: the largest chain held 3.9 GB for about 25 MB of distinct results, and the copies were 11.6 GB of a 16.7 GB database. The history is now built from the chain's rows when a task runs (see ``chain_history`` in the submission package), so the copy is dropped here, at the one place every write of the column goes through.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from api.core.agent_task_search_text import CHAIN_COPY_KEY


def without_chain_copy(artifacts: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """``artifacts`` without the copy of the earlier turns. The dictionary passed in is not changed, because the caller still uses it for the run in progress."""
    if not isinstance(artifacts, dict) or CHAIN_COPY_KEY not in artifacts:
        return artifacts
    return {key: value for key, value in artifacts.items() if key != CHAIN_COPY_KEY}
