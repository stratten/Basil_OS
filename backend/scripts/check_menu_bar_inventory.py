#!/usr/bin/env python3
"""Drift check: tray menu source <-> Python menu_bar_inventory catalog.

The setup agent describes the Basil menu bar dropdown to new users
during onboarding. The list of items lives in two places:

  * Source of truth — the Electron tray menu:
    ``desktop/src/main/tray/trayController.ts`` (``rebuildMenu``)
  * Mirror for prompt rendering — Python:
    ``backend/src/api/services/setup_assistant/agent_graph/menu_bar_inventory.py``

This script reads the ordered ``label:`` string literals out of
``rebuildMenu`` and compares them against ``canonical_menu_titles()``
from the Python catalog. Drift exits 1 with an actionable diff.
``scripts/build-setup-assistant-assets.sh`` runs this on every dev
(``dev.sh``) and release build, so a developer who edits the tray menu
without updating the catalog finds out immediately rather than in a
user-facing hallucination.

Stdlib only — runs cleanly in CI without a venv.
"""

from __future__ import annotations

import argparse
import importlib.util
import re
import sys
from pathlib import Path
from typing import Iterable, List


REPO_ROOT = Path(__file__).resolve().parents[2]
TRAY_SOURCE = REPO_ROOT / "desktop" / "src" / "main" / "tray" / "trayController.ts"
PY_CATALOG = (
    REPO_ROOT
    / "backend"
    / "src"
    / "api"
    / "services"
    / "setup_assistant"
    / "agent_graph"
    / "menu_bar_inventory.py"
)

_REBUILD_MENU_START = "private rebuildMenu("

# Matches ``label: '...'`` or ``label: "..."``. The body allows escaped
# characters so a future ``\'`` inside a title does not end the match early.
_LABEL_RE = re.compile(
    r"""\blabel:\s*
        (?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")
    """,
    re.VERBOSE,
)


def _unescape(raw: str) -> str:
    return re.sub(r"\\(.)", r"\1", raw)


def _rebuild_menu_body(source: str) -> str:
    """Return the text of ``rebuildMenu``, from its signature to the closing brace of the method."""

    start = source.find(_REBUILD_MENU_START)
    if start < 0:
        raise ValueError(f"`{_REBUILD_MENU_START}` was not found in {TRAY_SOURCE.name}.")
    # The method is indented two spaces, so its closing brace is the next line that is exactly "  }".
    end = source.find("\n  }\n", start)
    if end < 0:
        raise ValueError(f"The end of `rebuildMenu` was not found in {TRAY_SOURCE.name}.")
    return source[start:end]


def parse_tray_titles(source: str) -> List[str]:
    """Return the ordered menu titles from the tray controller source.

    Leading whitespace is trimmed: the ``"   Transcription History"`` indent
    prefix is a rendering detail, not part of the canonical title.
    """

    body = _rebuild_menu_body(source)
    titles: List[str] = []
    for match in _LABEL_RE.finditer(body):
        raw = match.group(1) if match.group(1) is not None else match.group(2)
        titles.append(_unescape(raw).lstrip())
    return titles


def _load_catalog():
    """Import ``menu_bar_inventory.py`` directly from disk.

    We do not want to depend on the surrounding ``api.*`` package
    being importable (it pulls in fastapi and the rest of the runtime
    stack), so this script imports the catalog module in isolation
    via ``importlib.util`` instead of via ``import api.services...``.
    """

    spec = importlib.util.spec_from_file_location(
        "menu_bar_inventory_for_drift_check", PY_CATALOG
    )
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load Python catalog at {PY_CATALOG}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _diff(tray_titles: List[str], python_titles: List[str]) -> List[str]:
    """Format a human-readable diff of two ordered title lists.

    Returns an empty list when the lists match exactly. Otherwise
    returns lines suitable for printing — grouped by drift kind
    (added in the tray, removed from the tray, reorder-only) so the developer
    can act on the most relevant case first.
    """

    if tray_titles == python_titles:
        return []

    tray_set = set(tray_titles)
    py_set = set(python_titles)
    added = [t for t in tray_titles if t not in py_set]
    removed = [t for t in python_titles if t not in tray_set]
    lines: List[str] = []

    if added:
        lines.append("  In the tray menu but missing from menu_bar_inventory.py:")
        for title in added:
            lines.append(f'    + "{title}"')
    if removed:
        lines.append("  In menu_bar_inventory.py but missing from the tray menu:")
        for title in removed:
            lines.append(f'    - "{title}"')
    if not added and not removed:
        # Same set, different order — show both orderings side by side
        # so the developer can spot the swap quickly.
        lines.append("  Reorder-only drift (same items, different order):")
        lines.append("    Tray order:")
        for i, title in enumerate(tray_titles, 1):
            lines.append(f'      {i:2d}. "{title}"')
        lines.append("    Python order:")
        for i, title in enumerate(python_titles, 1):
            lines.append(f'      {i:2d}. "{title}"')
    return lines


def _format_titles(titles: Iterable[str]) -> str:
    return "\n".join(f'  {i + 1:2d}. "{t}"' for i, t in enumerate(titles))


def main(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        default=True,
        help="Default mode. Diff tray titles against menu_bar_inventory.py and exit 1 on drift.",
    )
    parser.add_argument(
        "--print-tray",
        action="store_true",
        help="Print the parsed tray titles (debugging aid) and exit 0 without diffing.",
    )
    args = parser.parse_args(argv)

    if not TRAY_SOURCE.exists():
        print(f"ERROR: tray menu source not found at {TRAY_SOURCE}", file=sys.stderr)
        return 2
    if not PY_CATALOG.exists():
        print(f"ERROR: Python catalog not found at {PY_CATALOG}", file=sys.stderr)
        return 2

    catalog = _load_catalog()
    python_titles = catalog.canonical_menu_titles()

    try:
        tray_titles = parse_tray_titles(TRAY_SOURCE.read_text(encoding="utf-8"))
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if args.print_tray:
        print(f"Parsed {len(tray_titles)} titles from {TRAY_SOURCE.name}:")
        print(_format_titles(tray_titles))
        return 0

    diff_lines = _diff(tray_titles, python_titles)
    if not diff_lines:
        print(f"OK   menu bar inventory in sync ({len(tray_titles)} items)")
        return 0

    rel_tray = TRAY_SOURCE.relative_to(REPO_ROOT)
    rel_py = PY_CATALOG.relative_to(REPO_ROOT)
    print("Menu bar inventory drift detected.", file=sys.stderr)
    print(f"  Tray menu source: {rel_tray}", file=sys.stderr)
    print(f"  Python catalog:   {rel_py}", file=sys.stderr)
    print("", file=sys.stderr)
    for line in diff_lines:
        print(line, file=sys.stderr)
    print("", file=sys.stderr)
    print("Update one or the other, then re-run.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
