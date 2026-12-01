"""Mines real spoken requests from the owner's local agent-task history into a local-only scenario corpus.

The output holds the owner's own words, so it is only ever written to a path that Git ignores (or outside the repository), never committed, and never sent anywhere. Titles and results are not copied, only the request and how the real task ended.
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CORPUS_PATH = REPO_ROOT / "local" / "orchestrator-corpus" / "scenarios.jsonl"
MIN_WORDS = 3
MAX_CHARACTERS = 400
_SECRET = re.compile(r"(sk-[A-Za-z0-9_-]{16,}|api[_ -]?key|password|passcode|secret|token\s*[:=]|bearer\s+[A-Za-z0-9._-]{16,}|\b[0-9a-f]{32,}\b|\b\d{13,19}\b)", re.IGNORECASE)


class CorpusLocationError(RuntimeError):
    """The requested output path is inside the repository and not ignored by Git."""


def assert_git_ignored(path: Path) -> None:
    """Refuse to write real prompts anywhere Git could pick them up."""
    resolved = path.resolve()
    try:
        relative = resolved.relative_to(REPO_ROOT)
    except ValueError:
        return
    ignored = subprocess.run(["git", "check-ignore", "-q", "--", str(relative)], cwd=REPO_ROOT, capture_output=True, check=False)
    if ignored.returncode != 0:
        raise CorpusLocationError(f"{relative} is not ignored by Git, so real prompts must not be written there.")


def _usable(prompt: str) -> bool:
    words = prompt.split()
    return len(words) >= MIN_WORDS and len(prompt) <= MAX_CHARACTERS and not _SECRET.search(prompt)


def mine_scenarios(database_path: Path, limit: int = 200) -> list[dict]:
    """Direct, user-started root tasks, newest first, with duplicates and anything that looks like a secret removed."""
    connection = sqlite3.connect(f"file:{database_path}?mode=ro", uri=True)
    try:
        rows = connection.execute(
            """
            SELECT id, transcribed_prompt, status FROM agent_tasks
            WHERE origin_type IS NULL AND (root_task_id IS NULL OR root_task_id = id) AND TRIM(COALESCE(transcribed_prompt, '')) <> ''
            ORDER BY timestamp DESC
            """
        ).fetchall()
    finally:
        connection.close()
    mined: list[dict] = []
    seen: set[str] = set()
    for task_id, prompt, status in rows:
        text = " ".join(str(prompt).split())
        key = text.lower()
        if key in seen or not _usable(text):
            continue
        seen.add(key)
        mined.append({"id": "mined-" + hashlib.sha1(str(task_id).encode("utf-8")).hexdigest()[:10], "utterance": text, "real_status": str(status or "")})
        if len(mined) >= limit:
            break
    return mined


def write_corpus(scenarios: list[dict], path: Optional[Path] = None) -> Path:
    destination = Path(path) if path is not None else DEFAULT_CORPUS_PATH
    assert_git_ignored(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).isoformat()
    destination.write_text("".join(json.dumps({**record, "mined_at": stamp}, ensure_ascii=False) + "\n" for record in scenarios), encoding="utf-8")
    return destination
