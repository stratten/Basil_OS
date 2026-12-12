"""Removes the stored copies of earlier turns from existing follow-up rows, without losing anything the run-time rebuild cannot reproduce.

Follow-ups used to store a copy of every earlier turn, with its full result, in ``accumulated_artifacts`` (see ``agent_task_chain_history``). New rows no longer do, and a follow-up's history is built from the chain's rows when it runs. This module shrinks the rows written before that change.

A copy is dropped only when the rebuild would produce exactly the same turn from the chain's own rows: the same id, text, result, operation, and sequence. A turn the rebuild cannot reproduce, because its row was deleted or its stored result was replaced later, is kept in the row under ``superseded_chain_turns``, so the only surviving record of it is never thrown away. Only finished tasks are changed, each in its own guarded update, in small batches, so it is safe to run while the backend is running.

The standard library and ``agent_task_chain_history`` are all it needs, so it runs without starting the backend.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import time
from dataclasses import dataclass, field
from datetime import datetime
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterable, List, Optional

from api.core.agent_task_chain_history import CHAIN_HISTORY_KEY, chain_agent_task_artifacts, turns_before

PRESERVED_KEY = "superseded_chain_turns"
TERMINAL_STATUSES = ("completed", "failed", "canceled")
COMPARED_FIELDS = ("id", "root_task_id", "previous_task_id", "sequence", "text", "result", "operation")
CHAIN_COLUMNS = (
    "id, root_task_id, previous_task_id, chain_sequence_number, transcribed_prompt, timestamp, status, result_data, operation_parameters"
)


@dataclass
class RowPlan:
    task_id: str
    original_bytes: int
    new_json: Optional[str] = None
    skip_reason: Optional[str] = None
    dropped_items: int = 0
    preserved_items: List[Dict[str, Any]] = field(default_factory=list)
    extra_rebuilt_ids: List[str] = field(default_factory=list)


@dataclass
class ShrinkReport:
    rows_examined: int = 0
    rows_with_copy: int = 0
    rows_shrunk: int = 0
    rows_changed_while_running: int = 0
    skipped: Dict[str, int] = field(default_factory=dict)
    bytes_before: int = 0
    bytes_after: int = 0
    items_dropped: int = 0
    items_preserved: int = 0
    preserved_bytes: int = 0
    extra_rebuilt_turns: int = 0

    def skip(self, reason: str) -> None:
        self.skipped[reason] = self.skipped.get(reason, 0) + 1


def _comparable(item: Dict[str, Any]) -> Dict[str, Any]:
    return {name: item.get(name) for name in COMPARED_FIELDS}


def _chain_record(row: sqlite3.Row) -> SimpleNamespace:
    """A chain row as ``row_to_agent_task`` reads it, so the rebuild here sees what the backend sees."""
    return SimpleNamespace(
        id=row["id"],
        root_task_id=row["root_task_id"],
        previous_task_id=row["previous_task_id"],
        chain_sequence_number=row["chain_sequence_number"] if row["chain_sequence_number"] is not None else 0,
        transcribed_prompt=row["transcribed_prompt"],
        timestamp=datetime.fromisoformat(row["timestamp"]),
        status=row["status"],
        result_data=json.loads(row["result_data"]) if row["result_data"] else {},
        operation_parameters=json.loads(row["operation_parameters"]) if row["operation_parameters"] else {},
    )


def plan_row(task: SimpleNamespace, status: str, artifacts_json: str, chain: List[SimpleNamespace]) -> RowPlan:
    """What to do with one row: shrink it, leave it, or skip it and say why."""
    plan = RowPlan(task_id=task.id, original_bytes=len(artifacts_json.encode("utf-8")))
    if status not in TERMINAL_STATUSES:
        plan.skip_reason = "task is not finished"
        return plan
    try:
        artifacts = json.loads(artifacts_json)
    except ValueError:
        plan.skip_reason = "artifacts are not valid JSON"
        return plan
    if not isinstance(artifacts, dict) or CHAIN_HISTORY_KEY not in artifacts:
        plan.skip_reason = "no copy stored"
        return plan
    copy = artifacts[CHAIN_HISTORY_KEY]
    if not isinstance(copy, list) or not all(isinstance(item, dict) for item in copy):
        plan.skip_reason = "copy has an unexpected shape"
        return plan

    rebuilt = chain_agent_task_artifacts(turns_before(chain, task))
    rebuilt_by_id = {item["id"]: item for item in rebuilt}
    copied_ids = {item.get("id") for item in copy}
    plan.extra_rebuilt_ids = [item["id"] for item in rebuilt if item["id"] not in copied_ids]
    for item in copy:
        reproduced = rebuilt_by_id.get(item.get("id"))
        if reproduced is not None and _comparable(reproduced) == _comparable(item):
            plan.dropped_items += 1
        else:
            plan.preserved_items.append(item)

    shrunk = {key: value for key, value in artifacts.items() if key != CHAIN_HISTORY_KEY}
    if plan.preserved_items:
        shrunk[PRESERVED_KEY] = plan.preserved_items
    plan.new_json = json.dumps(shrunk)
    return plan


def _apply_batch(conn: sqlite3.Connection, batch: List[RowPlan], report: ShrinkReport) -> None:
    """Writes one batch in one short transaction. A row that changed since it was read, in size or in status, is left alone."""
    placeholders = ", ".join("?" for _ in TERMINAL_STATUSES)
    conn.execute("BEGIN IMMEDIATE")
    try:
        for plan in batch:
            cursor = conn.execute(
                f"UPDATE agent_tasks SET accumulated_artifacts = ? WHERE id = ? "
                f"AND LENGTH(CAST(accumulated_artifacts AS BLOB)) = ? AND status IN ({placeholders})",
                (plan.new_json, plan.task_id, plan.original_bytes, *TERMINAL_STATUSES),
            )
            if cursor.rowcount == 1:
                report.rows_shrunk += 1
                report.bytes_after += len((plan.new_json or "").encode("utf-8"))
            else:
                report.rows_changed_while_running += 1
                report.bytes_after += plan.original_bytes
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def shrink(
    db_path: str,
    *,
    apply: bool,
    batch_size: int = 20,
    pause_seconds: float = 0.2,
    max_rows: Optional[int] = None,
    progress: Callable[[str], None] = lambda message: None,
) -> ShrinkReport:
    """Plans, and when ``apply`` is true carries out, the removal of stored chain copies. A dry run changes nothing."""
    report = ShrinkReport()
    # A dry run opens the file read-only, so it cannot change anything even by mistake.
    if apply:
        conn = sqlite3.connect(db_path, timeout=60, isolation_level=None)
    else:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=60, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout = 60000")
        roots = [
            row[0]
            for row in conn.execute(
                "SELECT COALESCE(root_task_id, id) FROM agent_tasks WHERE previous_task_id IS NOT NULL "
                "GROUP BY COALESCE(root_task_id, id) ORDER BY MAX(LENGTH(CAST(accumulated_artifacts AS BLOB))) DESC"
            )
        ]
        batch: List[RowPlan] = []
        for root_index, root_id in enumerate(roots, start=1):
            chain = [
                _chain_record(row)
                for row in conn.execute(
                    f"SELECT {CHAIN_COLUMNS} FROM agent_tasks WHERE id = ? OR root_task_id = ? ORDER BY chain_sequence_number ASC",
                    (root_id, root_id),
                )
            ]
            for task in chain:
                if not task.previous_task_id:
                    continue
                if max_rows is not None and report.rows_with_copy >= max_rows:
                    break
                row = conn.execute("SELECT accumulated_artifacts FROM agent_tasks WHERE id = ?", (task.id,)).fetchone()
                if row is None or not row[0]:
                    continue
                report.rows_examined += 1
                plan = plan_row(task, task.status, row[0], chain)
                if plan.skip_reason == "no copy stored":
                    continue
                report.rows_with_copy += 1
                report.bytes_before += plan.original_bytes
                report.extra_rebuilt_turns += len(plan.extra_rebuilt_ids)
                if plan.skip_reason:
                    report.skip(plan.skip_reason)
                    report.bytes_after += plan.original_bytes
                    continue
                report.items_dropped += plan.dropped_items
                report.items_preserved += len(plan.preserved_items)
                report.preserved_bytes += len(json.dumps(plan.preserved_items).encode("utf-8")) if plan.preserved_items else 0
                if not apply:
                    report.bytes_after += len((plan.new_json or "").encode("utf-8"))
                    continue
                batch.append(plan)
                if len(batch) >= batch_size:
                    _apply_batch(conn, batch, report)
                    batch = []
                    time.sleep(pause_seconds)
            progress(f"chain {root_index}/{len(roots)}: {report.rows_shrunk if apply else report.rows_with_copy} rows, {report.bytes_before / 1e6:.0f} MB before")
            if max_rows is not None and report.rows_with_copy >= max_rows:
                break
        if batch:
            _apply_batch(conn, batch, report)
    finally:
        conn.close()
    return report


def other_processes_with_file_open(path: str, lister: Optional[Callable[[str], List[int]]] = None) -> List[int]:
    """Process ids other than this one that have ``path`` open. A VACUUM needs the database to itself."""
    def list_with_lsof(target: str) -> List[int]:
        completed = subprocess.run(["/usr/sbin/lsof", "-t", target], capture_output=True, text=True, timeout=60)
        return [int(line) for line in completed.stdout.split() if line.strip().isdigit()]

    found = (lister or list_with_lsof)(path)
    return sorted({pid for pid in found if pid != os.getpid()})


def vacuum(db_path: str, *, lister: Optional[Callable[[str], List[int]]] = None, progress: Callable[[str], None] = lambda message: None) -> Dict[str, int]:
    """Checkpoints the write-ahead log and rebuilds the file so the space the removed copies held is returned to the disk.

    Refuses to run while any other process has the database open, because a VACUUM holds the write lock for its whole run and the backend would fail its writes, and when the disk does not have room for a second copy of the file.
    """
    holders = other_processes_with_file_open(db_path, lister)
    if holders:
        raise RuntimeError(f"Other processes have the database open (process ids {holders}). Quit Basil and the backend first.")
    size_before = os.path.getsize(db_path)
    free = shutil.disk_usage(os.path.dirname(db_path) or ".").free
    if free < size_before:
        raise RuntimeError(f"Only {free} bytes are free and the database is {size_before} bytes, which is not enough room to rebuild it.")
    conn = sqlite3.connect(db_path, timeout=60, isolation_level=None)
    try:
        progress("checkpointing the write-ahead log")
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        progress("running VACUUM")
        conn.execute("VACUUM")
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        progress("checking integrity")
        verdict = conn.execute("PRAGMA quick_check").fetchone()[0]
    finally:
        conn.close()
    if verdict != "ok":
        raise RuntimeError(f"The integrity check after VACUUM said: {verdict}")
    return {"bytes_before": size_before, "bytes_after": os.path.getsize(db_path)}


def backup(db_path: str, backup_path: str) -> int:
    """A consistent copy of the database taken in one read transaction, which a busy backend cannot restart, with the free space compacted out of it. Returns its size in bytes."""
    if os.path.exists(backup_path):
        raise RuntimeError(f"{backup_path} already exists.")
    conn = sqlite3.connect(db_path, timeout=60, isolation_level=None)
    try:
        conn.execute("VACUUM INTO ?", (backup_path,))
    finally:
        conn.close()
    return os.path.getsize(backup_path)


def format_report(report: ShrinkReport, *, apply: bool) -> str:
    lines: Iterable[str] = (
        f"{'APPLIED' if apply else 'DRY RUN (nothing was changed)'}",
        f"rows examined:               {report.rows_examined}",
        f"rows holding a copy:         {report.rows_with_copy}",
        f"rows shrunk:                 {report.rows_shrunk}" if apply else f"rows that would shrink:     {report.rows_with_copy - sum(report.skipped.values())}",
        f"rows changed while running:  {report.rows_changed_while_running}",
        f"skipped:                     {json.dumps(report.skipped) if report.skipped else 'none'}",
        f"copied turns dropped:        {report.items_dropped}",
        f"copied turns preserved:      {report.items_preserved} ({report.preserved_bytes / 1e6:.2f} MB, kept under {PRESERVED_KEY})",
        f"turns the rebuild adds:      {report.extra_rebuilt_turns}",
        f"column size before:          {report.bytes_before / 1e6:.1f} MB",
        f"column size after:           {report.bytes_after / 1e6:.1f} MB",
    )
    return "\n".join(lines)
