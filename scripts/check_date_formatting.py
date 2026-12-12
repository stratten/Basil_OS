#!/usr/bin/env python3
"""Static check keeping every user-visible date and time in Basil's web components on the shared formatting engine.

`web-components/shared/format/timestampDisplay.ts` is the only place that turns a date or time into display text, because it follows the Date & Time preferences in Settings (relative or absolute style, date format, time format). Formatting a date anywhere else makes that surface ignore the preferences, which is how the conversation sidebar and the agent task list once disagreed.

This script scans every non-test `*.ts` and `*.tsx` file under `web-components/*/src/` and `web-components/shared/` and flags these calls:
  - `toLocaleDateString(` and `toLocaleTimeString(`
  - `toLocaleString(` whose argument list names a date or time option (`year`, `month`, `day`, `weekday`, `hour`, `minute`, `second`, `dateStyle`, `timeStyle`, `hour12`, `hourCycle`); number formatting such as `count.toLocaleString('en-US')` is not flagged
  - `Intl.DateTimeFormat`
  - `toDateString(` and `toTimeString(`

Comments are blanked before scanning, keeping line numbers. A file that has a real reason to call these is named in `ALLOWED_FILES` with its reason. An entry whose file no longer contains a match is reported as stale and fails the check, so the allowlist cannot quietly outlive its reason.

Usage:
    python3 scripts/check_date_formatting.py
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_COMPONENTS_ROOT = REPO_ROOT / "web-components"

ALLOWED_FILES: dict[str, str] = {
    "web-components/shared/format/timestampDisplay.ts": "The shared engine itself: it is the one place that formats dates and times for display.",
    "web-components/AgentTaskResult/src/components/scheduled/scheduledAgentTaskHelpers.ts": "Reads the machine's time zone and builds the machine-format year, month, day, hour, and minute values that a scheduled run's date and time inputs require; none of it is shown as text.",
}

BLOCK_COMMENT_PATTERN = re.compile(r"/\*.*?\*/", re.DOTALL)
LINE_COMMENT_PATTERN = re.compile(r"(?<![:\"'`])//[^\n]*")
SIMPLE_PATTERNS = (
    ("toLocaleDateString", re.compile(r"\btoLocaleDateString\s*\(")),
    ("toLocaleTimeString", re.compile(r"\btoLocaleTimeString\s*\(")),
    ("Intl.DateTimeFormat", re.compile(r"\bIntl\.DateTimeFormat\b")),
    ("toDateString", re.compile(r"\btoDateString\s*\(")),
    ("toTimeString", re.compile(r"\btoTimeString\s*\(")),
)
LOCALE_STRING_PATTERN = re.compile(r"\btoLocaleString\s*\(([^)]*)\)", re.DOTALL)
DATE_OPTION_PATTERN = re.compile(r"\b(year|month|day|weekday|hour|minute|second|dateStyle|timeStyle|hour12|hourCycle)\b")


def _blank_preserving_lines(match: re.Match[str]) -> str:
    return "\n" * match.group(0).count("\n")


def strip_comments(content: str) -> str:
    content = BLOCK_COMMENT_PATTERN.sub(_blank_preserving_lines, content)
    return LINE_COMMENT_PATTERN.sub("", content)


def find_violations(content: str) -> list[tuple[int, str]]:
    """Return the (line, call name) of every ad hoc date or time formatting call in TypeScript source."""
    text = strip_comments(content)
    found: list[tuple[int, str]] = []
    for name, pattern in SIMPLE_PATTERNS:
        for match in pattern.finditer(text):
            found.append((text.count("\n", 0, match.start()) + 1, name))
    for match in LOCALE_STRING_PATTERN.finditer(text):
        if DATE_OPTION_PATTERN.search(match.group(1)):
            found.append((text.count("\n", 0, match.start()) + 1, "toLocaleString with date options"))
    return sorted(found)


def iter_source_files() -> list[Path]:
    files: list[Path] = []
    for root in [*sorted(WEB_COMPONENTS_ROOT.glob("*/src")), WEB_COMPONENTS_ROOT / "shared"]:
        if not root.is_dir():
            continue
        for path in sorted([*root.rglob("*.ts"), *root.rglob("*.tsx")]):
            relative_parts = path.relative_to(root).parts
            if "node_modules" in relative_parts or "dist" in relative_parts:
                continue
            name = path.name
            if re.search(r"\.(test|spec)\.tsx?$", name) or name.endswith(".d.ts"):
                continue
            files.append(path)
    return files


def collect_findings() -> dict[str, list[tuple[int, str]]]:
    findings: dict[str, list[tuple[int, str]]] = {}
    for path in iter_source_files():
        violations = find_violations(path.read_text(encoding="utf-8"))
        if violations:
            findings[path.relative_to(REPO_ROOT).as_posix()] = violations
    return findings


def run_check() -> int:
    findings = collect_findings()
    stale = sorted(file for file in ALLOWED_FILES if file not in findings)
    unlisted = {file: hits for file, hits in findings.items() if file not in ALLOWED_FILES}
    for file in stale:
        print(f"check_date_formatting: stale allowlist entry (no ad hoc date formatting remains in it): {file}")
    if not unlisted and not stale:
        print("check_date_formatting: every user-visible date and time goes through the shared engine.")
        return 0
    if unlisted:
        print("check_date_formatting: found date or time formatting outside web-components/shared/format/timestampDisplay.ts.")
        print("Use formatTimestampForDisplay, formatBackendTimestampForDisplay, formatTimeOfDayForDisplay, or formatDateOnlyForDisplay with the preferences from useDateDisplayPreferences, so the text follows Settings > Date & Time.")
        for file in sorted(unlisted):
            for line, name in unlisted[file]:
                print(f"  {file}:{line}  {name}")
    return 1


def main() -> int:
    return run_check()


if __name__ == "__main__":
    sys.exit(main())
