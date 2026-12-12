#!/usr/bin/env python3
"""Removes the stored copies of earlier turns from follow-up rows, then optionally rebuilds the database file.

Run it in three steps, and read what each one prints before going on:

  1. Dry run (changes nothing):
       .venv/bin/python scripts/shrink_agent_task_chain_copies.py

  2. Take a backup and shrink the rows. This is safe while Basil is running, because it changes only finished tasks, a few at a time:
       .venv/bin/python scripts/shrink_agent_task_chain_copies.py --apply --backup ~/.basil/knowledge_base.pre-chain-copy-shrink.db

  3. Quit Basil and its backend, then give the freed space back to the disk. It refuses to run while anything else has the database open:
       .venv/bin/python scripts/shrink_agent_task_chain_copies.py --vacuum

See backend/src/api/core/agent_task_chain_shrink.py for exactly what is dropped and what is kept.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend" / "src"))

from api.core import agent_task_chain_shrink as shrinker  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--db", default=os.path.expanduser("~/.basil/knowledge_base.db"), help="the database file")
    parser.add_argument("--apply", action="store_true", help="shrink the rows; without it nothing is changed")
    parser.add_argument("--backup", metavar="PATH", help="write a backup copy of the database here first; required with --apply unless --no-backup is given")
    parser.add_argument("--no-backup", action="store_true", help="shrink without taking a backup")
    parser.add_argument("--batch-size", type=int, default=20, help="rows changed per transaction")
    parser.add_argument("--pause", type=float, default=0.2, help="seconds to wait between batches so the backend's own writes get in")
    parser.add_argument("--max-rows", type=int, help="stop after this many rows holding a copy, for a staged first run")
    parser.add_argument("--vacuum", action="store_true", help="rebuild the file to return the freed space; refuses to run while another process has the database open")
    args = parser.parse_args()

    if not os.path.exists(args.db):
        print(f"{args.db} does not exist.", file=sys.stderr)
        return 2

    def progress(message: str) -> None:
        print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)

    if args.vacuum:
        outcome = shrinker.vacuum(args.db, progress=progress)
        print(f"VACUUM finished: {outcome['bytes_before'] / 1e9:.2f} GB -> {outcome['bytes_after'] / 1e9:.2f} GB. Integrity check: ok.")
        return 0

    if args.apply and not args.backup and not args.no_backup:
        print("Refusing to change the database without a backup. Pass --backup PATH, or --no-backup if you really mean it.", file=sys.stderr)
        return 2
    if args.apply and args.backup:
        progress(f"writing a backup to {args.backup}")
        size = shrinker.backup(args.db, os.path.expanduser(args.backup))
        progress(f"backup written, {size / 1e9:.2f} GB")

    report = shrinker.shrink(
        args.db,
        apply=args.apply,
        batch_size=args.batch_size,
        pause_seconds=args.pause,
        max_rows=args.max_rows,
        progress=progress,
    )
    print(shrinker.format_report(report, apply=args.apply))
    if not args.apply:
        print("\nNothing was changed. Run again with --apply and --backup PATH to shrink the rows.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
