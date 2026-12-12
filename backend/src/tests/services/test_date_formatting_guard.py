from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest


def _load_guard_module():
    script_path = Path(__file__).resolve().parents[4] / "scripts" / "check_date_formatting.py"
    spec = importlib.util.spec_from_file_location("check_date_formatting", script_path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


guard = _load_guard_module()


def test_date_and_time_formatting_calls_are_flagged_with_their_lines() -> None:
    source = (
        "const a = date.toLocaleDateString(undefined, { month: 'short' });\n"
        "const b = date.toLocaleTimeString();\n"
        "const c = new Intl.DateTimeFormat('en-US').format(date);\n"
        "const d = date.toDateString();\n"
        "const e = date.toTimeString();\n"
    )
    assert guard.find_violations(source) == [
        (1, "toLocaleDateString"),
        (2, "toLocaleTimeString"),
        (3, "Intl.DateTimeFormat"),
        (4, "toDateString"),
        (5, "toTimeString"),
    ]


def test_to_locale_string_is_flagged_only_when_it_names_a_date_option() -> None:
    source = (
        "const n = count.toLocaleString('en-US');\n"
        "const m = total.toLocaleString();\n"
        "const when = parsed.toLocaleString(undefined, {\n  month: 'short',\n  hour: 'numeric',\n});\n"
    )
    assert guard.find_violations(source) == [(3, "toLocaleString with date options")]


def test_comments_are_not_scanned_and_line_numbers_survive_them() -> None:
    source = "// date.toLocaleDateString()\n/* date.toDateString()\n   more */\nconst x = date.toLocaleTimeString();\n"
    assert guard.find_violations(source) == [(4, "toLocaleTimeString")]


def test_empty_source_has_no_violations() -> None:
    assert guard.find_violations("") == []


def test_check_fails_on_unlisted_file_and_on_stale_allowlist_entry(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(guard, "ALLOWED_FILES", {"web-components/shared/format/engine.ts": "Engine."})
    monkeypatch.setattr(guard, "collect_findings", lambda: {"web-components/X/src/a.ts": [(7, "toLocaleDateString")]})
    assert guard.run_check() == 1
    output = capsys.readouterr().out
    assert "web-components/X/src/a.ts:7  toLocaleDateString" in output
    assert "stale allowlist entry" in output and "web-components/shared/format/engine.ts" in output


def test_check_passes_when_only_allowlisted_files_format_dates(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(guard, "ALLOWED_FILES", {"web-components/shared/format/engine.ts": "Engine."})
    monkeypatch.setattr(guard, "collect_findings", lambda: {"web-components/shared/format/engine.ts": [(3, "toLocaleDateString")]})
    assert guard.run_check() == 0
    assert "goes through the shared engine" in capsys.readouterr().out


def test_the_real_tree_passes_the_guard() -> None:
    assert guard.run_check() == 0
