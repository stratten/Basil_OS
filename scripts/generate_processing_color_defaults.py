#!/usr/bin/env python3
"""Generate processing-color default modules for Python and the React bundles
from the canonical data file.

Hand-edited source of truth:
    scripts/data/processing_color_defaults.json

It holds two normalized RGB triples, `processing_base` and `processing_accent`,
each a list of three numbers between 0 and 1. They were taken from the Swift
host's `defaultProcessingBase` and `defaultProcessingAccent`, which is archived.

Generated outputs (overwritten on every run; loud warning if content changed):
    backend/src/api/core/models/generated_processing_colors.py
    web-components/AgentTaskResult/src/theme/generated-defaults.ts
    web-components/AgentTaskCaptureInput/src/theme/generated-defaults.ts

This script is invoked from scripts/build-agent-task-assets.sh as STEP 0, so dev (dev.sh)
and release (build/scripts/build_electron_app.sh) builds keep all three
runtimes synchronized without any manual step. Direct invocation also works:

    python3 scripts/generate_processing_color_defaults.py

If the data file is missing or malformed, the script aborts with a non-zero
exit code so the build fails loudly rather than silently shipping stale
defaults.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent

COLOR_SOURCE = REPO_ROOT / "scripts" / "data" / "processing_color_defaults.json"

PYTHON_OUTPUT = (
    REPO_ROOT
    / "backend"
    / "src"
    / "api"
    / "core"
    / "models"
    / "generated_processing_colors.py"
)

MINION_TS_OUTPUT = (
    REPO_ROOT
    / "web-components"
    / "AgentTaskResult"
    / "src"
    / "theme"
    / "generated-defaults.ts"
)

AGENT_TASK_CAPTURE_TS_OUTPUT = (
    REPO_ROOT
    / "web-components"
    / "AgentTaskCaptureInput"
    / "src"
    / "theme"
    / "generated-defaults.ts"
)

GENERATOR_REL_PATH = "scripts/generate_processing_color_defaults.py"
SOURCE_REL_PATH = "scripts/data/processing_color_defaults.json"

RGB = Tuple[float, float, float]


def _load_color(data: dict, key: str) -> RGB:
    """Return the normalized (R, G, B) triple stored under `key`, or exit
    with an error when it is missing, is not three numbers, or leaves the
    0 to 1 range."""

    value = data.get(key)
    if (
        not isinstance(value, list)
        or len(value) != 3
        or not all(isinstance(c, (int, float)) and not isinstance(c, bool) for c in value)
        or not all(0.0 <= c <= 1.0 for c in value)
    ):
        raise SystemExit(
            f"ERROR: `{key}` in {SOURCE_REL_PATH} must be a list of three "
            "numbers between 0 and 1."
        )
    return (float(value[0]), float(value[1]), float(value[2]))


def _hex_from_rgb(rgb: RGB) -> str:
    """Convert a normalized (R, G, B) triple to an upper-case `#RRGGBB`
    string. Mirrors the conversion the Swift `WKWebView` bridge uses when
    forwarding theme colors to the React runtime, so build-time and
    runtime hex values agree."""

    def _component(value: float) -> int:
        clamped = max(0.0, min(1.0, value))
        return round(clamped * 255)

    r, g, b = (_component(c) for c in rgb)
    return f"#{r:02X}{g:02X}{b:02X}"


def _format_python(base: RGB, accent: RGB) -> str:
    return (
        '"""AUTO-GENERATED. Do not edit by hand.\n'
        "\n"
        f"Generated from `{SOURCE_REL_PATH}` by `{GENERATOR_REL_PATH}`.\n"
        "Edit `processing_base` / `processing_accent` in that file and re-run\n"
        "the canonical asset builders to regenerate.\n"
        '"""\n'
        "\n"
        "from typing import Tuple\n"
        "\n"
        "DEFAULT_PROCESSING_BASE: Tuple[float, float, float] = (\n"
        f"    {base[0]:.6f},\n"
        f"    {base[1]:.6f},\n"
        f"    {base[2]:.6f},\n"
        ")\n"
        "\n"
        "DEFAULT_PROCESSING_ACCENT: Tuple[float, float, float] = (\n"
        f"    {accent[0]:.6f},\n"
        f"    {accent[1]:.6f},\n"
        f"    {accent[2]:.6f},\n"
        ")\n"
    )


def _format_typescript(base: RGB, accent: RGB) -> str:
    base_hex = _hex_from_rgb(base)
    accent_hex = _hex_from_rgb(accent)
    return (
        "// AUTO-GENERATED. Do not edit by hand.\n"
        "//\n"
        f"// Generated from `{SOURCE_REL_PATH}` by\n"
        f"// `{GENERATOR_REL_PATH}`.\n"
        "// Edit `processing_base` / `processing_accent` in that file and re-run\n"
        "// the canonical asset builders to regenerate.\n"
        "\n"
        "export const DEFAULT_PROCESSING_BASE_RGB: readonly [number, number, number] = [\n"
        f"  {base[0]:.6f},\n"
        f"  {base[1]:.6f},\n"
        f"  {base[2]:.6f},\n"
        "];\n"
        "\n"
        "export const DEFAULT_PROCESSING_ACCENT_RGB: readonly [number, number, number] = [\n"
        f"  {accent[0]:.6f},\n"
        f"  {accent[1]:.6f},\n"
        f"  {accent[2]:.6f},\n"
        "];\n"
        "\n"
        f'export const DEFAULT_PROCESSING_BASE_HEX = "{base_hex}";\n'
        f'export const DEFAULT_PROCESSING_ACCENT_HEX = "{accent_hex}";\n'
    )


def _write_if_changed(path: Path, content: str) -> bool:
    """Write `content` to `path`, creating parent directories as needed.
    Returns True if the file was created or its content changed (a "loud"
    event the build log surfaces); False if the file already matched."""

    path.parent.mkdir(parents=True, exist_ok=True)
    existed = path.exists()
    previous = path.read_text(encoding="utf-8") if existed else None
    if previous == content:
        return False
    path.write_text(content, encoding="utf-8")
    rel = path.relative_to(REPO_ROOT)
    if existed:
        print(
            f"WARNING: regenerated {rel} (content changed). "
            "Commit the updated file alongside your edit to the color data.",
            file=sys.stderr,
        )
    else:
        print(f"Created {rel}.", file=sys.stderr)
    return True


def main() -> int:
    if not COLOR_SOURCE.exists():
        print(f"ERROR: color data not found at {SOURCE_REL_PATH}.", file=sys.stderr)
        return 1

    try:
        data = json.loads(COLOR_SOURCE.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        print(f"ERROR: {SOURCE_REL_PATH} is not valid JSON: {error}", file=sys.stderr)
        return 1
    if not isinstance(data, dict):
        print(f"ERROR: {SOURCE_REL_PATH} must hold a JSON object.", file=sys.stderr)
        return 1
    base = _load_color(data, "processing_base")
    accent = _load_color(data, "processing_accent")

    python_changed = _write_if_changed(PYTHON_OUTPUT, _format_python(base, accent))
    agent_task_changed = _write_if_changed(
        MINION_TS_OUTPUT, _format_typescript(base, accent)
    )
    agent_task_capture_changed = _write_if_changed(
        AGENT_TASK_CAPTURE_TS_OUTPUT, _format_typescript(base, accent)
    )

    base_hex = _hex_from_rgb(base)
    accent_hex = _hex_from_rgb(accent)
    print(
        "Processing-color defaults: "
        f"base={base} ({base_hex}), accent={accent} ({accent_hex}).",
        file=sys.stderr,
    )
    if not (python_changed or agent_task_changed or agent_task_capture_changed):
        print("Generated files already up to date.", file=sys.stderr)

    return 0


if __name__ == "__main__":
    sys.exit(main())
