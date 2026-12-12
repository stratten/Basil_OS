"""Unsent follow-up and note drafts for an agent task chain.

The drafts are one JSON object in the nullable ``composer_drafts`` column of the chain's root row, so what someone has typed follows the conversation across windows, task switches, and relaunches instead of living only in one web page. Writing a draft touches nothing else on the row: no timestamp changes and no summary is recomputed, so a keystroke never reorders the sidebar or rebuilds the search entry.
"""

import json
import logging
import sqlite3
from typing import Any, Dict, List, Literal, Optional, Sequence

from ...infrastructure.connection import run_read_transaction, run_write_transaction_async
from .root_summary import root_task_id_for_agent_task

logger = logging.getLogger(__name__)

# Both boxes of a conversation, the one shown while a run is working and the one shown once it has finished, share the single "follow-up" draft. "note" is the draft the first box used to keep apart. It is still accepted so the page can read an old one, carry it into "follow-up", and clear it, but nothing writes it any more.
COMPOSER_DRAFT_KINDS = ("follow-up", "note")
MAX_DRAFT_HTML_CHARS = 200_000
MAX_DRAFT_REFERENCE_PATHS = 20
MAX_DRAFT_REFERENCE_PATH_LENGTH = 1024

ComposerDraftOutcome = Literal["ok", "not_found", "invalid_kind"]


def _parse_drafts(raw: Optional[str]) -> Dict[str, Dict[str, Any]]:
    """The stored drafts, or an empty mapping when the column is empty or holds something unreadable."""
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        logger.warning("Ignoring an unreadable composer_drafts value")
        return {}
    if not isinstance(parsed, dict):
        return {}
    drafts: Dict[str, Dict[str, Any]] = {}
    for kind in COMPOSER_DRAFT_KINDS:
        entry = parsed.get(kind)
        if not isinstance(entry, dict):
            continue
        html = entry.get("html")
        paths = entry.get("reference_paths")
        drafts[kind] = {
            "html": html if isinstance(html, str) else "",
            "reference_paths": [path for path in paths if isinstance(path, str)] if isinstance(paths, list) else [],
        }
    return drafts


def read_composer_drafts(conn: sqlite3.Connection, agent_task_id: str) -> Optional[Dict[str, Dict[str, Any]]]:
    """The chain's drafts keyed by kind, or None when the task does not exist. A chain with no draft answers an empty mapping."""
    root_task_id = root_task_id_for_agent_task(conn, agent_task_id)
    if not root_task_id:
        return None
    row = conn.execute("SELECT composer_drafts FROM agent_tasks WHERE id = ?", (root_task_id,)).fetchone()
    if row is None:
        return None
    return _parse_drafts(row["composer_drafts"])


def clean_draft_reference_paths(paths: Sequence[str]) -> List[str]:
    """Distinct, trimmed, single-line paths, capped at the number one box can hold."""
    cleaned: List[str] = []
    for path in paths:
        stripped = path.strip()
        if not stripped or len(stripped) > MAX_DRAFT_REFERENCE_PATH_LENGTH or any(ord(char) < 32 for char in stripped):
            continue
        if stripped not in cleaned:
            cleaned.append(stripped)
    return cleaned[:MAX_DRAFT_REFERENCE_PATHS]


def write_composer_draft(
    conn: sqlite3.Connection,
    agent_task_id: str,
    kind: str,
    html: str,
    reference_paths: Sequence[str],
) -> ComposerDraftOutcome:
    """Replace one box's draft on the chain's root row. An empty draft removes it, and the column goes back to NULL once no draft is left."""
    if kind not in COMPOSER_DRAFT_KINDS:
        return "invalid_kind"
    root_task_id = root_task_id_for_agent_task(conn, agent_task_id)
    if not root_task_id:
        return "not_found"
    row = conn.execute("SELECT composer_drafts FROM agent_tasks WHERE id = ?", (root_task_id,)).fetchone()
    if row is None:
        return "not_found"
    drafts = _parse_drafts(row["composer_drafts"])
    paths = clean_draft_reference_paths(reference_paths)
    if html == "" and not paths:
        drafts.pop(kind, None)
    else:
        drafts[kind] = {"html": html, "reference_paths": paths}
    stored = json.dumps(drafts, ensure_ascii=False) if drafts else None
    conn.execute("UPDATE agent_tasks SET composer_drafts = ? WHERE id = ?", (stored, root_task_id))
    return "ok"


async def write_composer_draft_async(
    db_path: str,
    agent_task_id: str,
    kind: str,
    html: str,
    reference_paths: Sequence[str],
) -> ComposerDraftOutcome:
    """Run ``write_composer_draft`` in its own write transaction on a worker thread."""
    return await run_write_transaction_async(
        db_path,
        "write_composer_draft",
        lambda conn: write_composer_draft(conn, agent_task_id, kind, html, reference_paths),
    )


def read_composer_drafts_sync(db_path: str, agent_task_id: str) -> Optional[Dict[str, Dict[str, Any]]]:
    """Read the chain's drafts on the calling thread; the route runs this on a worker thread."""
    return run_read_transaction(db_path, lambda conn: read_composer_drafts(conn, agent_task_id))
