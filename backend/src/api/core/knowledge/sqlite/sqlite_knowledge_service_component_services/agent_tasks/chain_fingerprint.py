"""A cheap description of one agent task chain's stored state.

Opening a long chain rebuilds tens of megabytes of detail, so the detail route keeps the result of a finished chain and reuses it. This fingerprint is how the route knows the stored chain has not changed since: it reads only a few small columns per turn and never the result or timeline payloads.
"""

import hashlib
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, FrozenSet, Optional, Tuple

TERMINAL_CHAIN_STATUSES = frozenset({"completed", "failed", "canceled"})

# A write that lands in the same clock second as an earlier write would not change `updated_at`, so a chain is only treated as settled once its newest write is at least this old.
SETTLE_SECONDS = 5.0


@dataclass(frozen=True)
class AgentTaskChainFingerprint:
    """The stored state of a chain, reduced to a version string and what it says about whether the chain can still change."""

    version: str
    all_terminal: bool
    newest_update_age_seconds: Optional[float]
    # The same description for each turn on its own, so a long chain with one turn still working can reuse what it built for every finished turn. `turn_order` is the turns by chain sequence, and `settled_turn_ids` are the turns that have finished and were last written long enough ago that no later write can share the clock second.
    turn_order: Tuple[str, ...] = ()
    turn_versions: Dict[str, str] = field(default_factory=dict)
    settled_turn_ids: FrozenSet[str] = frozenset()

    @property
    def is_settled(self) -> bool:
        """True when every turn has finished and the newest write is old enough that no write can share its clock second."""
        return (
            self.all_terminal
            and self.newest_update_age_seconds is not None
            and self.newest_update_age_seconds >= SETTLE_SECONDS
        )


def _parse_updated_at(value: Any) -> Optional[datetime]:
    if isinstance(value, datetime):
        parsed = value
    elif value:
        try:
            parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    # SQLite's CURRENT_TIMESTAMP is UTC without an offset.
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def read_chain_fingerprint(
    conn: sqlite3.Connection,
    root_task_id: str,
    now: Optional[datetime] = None,
) -> Optional[AgentTaskChainFingerprint]:
    """Fingerprint the chain that `get_agent_task_chain` returns for `root_task_id`; None when no such task exists."""
    rows = conn.execute(
        """
        SELECT id, status, chain_sequence_number, updated_at, title
        FROM agent_tasks
        WHERE id = ? OR root_task_id = ?
        ORDER BY chain_sequence_number ASC, id ASC
        """,
        (root_task_id, root_task_id),
    ).fetchall()
    if not rows:
        return None

    digest = hashlib.sha1(usedforsecurity=False)
    all_terminal = True
    newest: Optional[datetime] = None
    newest_is_unknown = False
    reference_time = now or datetime.now(timezone.utc)
    turn_order = []
    turn_versions: Dict[str, str] = {}
    settled_turn_ids = set()
    for row in rows:
        row_id, status, sequence, updated_at, title = row[0], row[1], row[2], row[3], row[4]
        described = repr((row_id, status, sequence, str(updated_at), title)).encode("utf-8")
        digest.update(described)
        is_terminal = (status or "").strip().lower() in TERMINAL_CHAIN_STATUSES
        if not is_terminal:
            all_terminal = False
        parsed = _parse_updated_at(updated_at)
        turn_order.append(row_id)
        turn_versions[row_id] = hashlib.sha1(described, usedforsecurity=False).hexdigest()
        if is_terminal and parsed is not None and (reference_time - parsed).total_seconds() >= SETTLE_SECONDS:
            settled_turn_ids.add(row_id)
        if parsed is None:
            newest_is_unknown = True
        elif newest is None or parsed > newest:
            newest = parsed

    age: Optional[float] = None
    if newest is not None and not newest_is_unknown:
        age = (reference_time - newest).total_seconds()
    return AgentTaskChainFingerprint(
        version=digest.hexdigest(),
        all_terminal=all_terminal,
        newest_update_age_seconds=age,
        turn_order=tuple(turn_order),
        turn_versions=turn_versions,
        settled_turn_ids=frozenset(settled_turn_ids),
    )
