"""Steer AppleScript that drives a browser's frontmost window toward the task's pinned Basil automation window.

A script that navigates or runs JavaScript through ``window 1``, ``front window``, or ``active tab`` without naming a window acts on whichever browser window happens to be in front. That is usually the user's own window and tab, so the page changes under them. When the task already has a dedicated automation window, the script should address it by ``window id``. A script that names any window id is treated as properly targeted, and a script that declares foreground intent is left to the foreground policy, so neither is affected.
"""

from __future__ import annotations

import re
from typing import List, Optional, Tuple

_NAMED_BROWSER_MARKERS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("Safari", ("safari",)),
    ("Chrome", ("google chrome", "com.google.chrome")),
    ("Edge", ("microsoft edge", "com.microsoft.edgemac")),
)
_SHORT_APPLICATION_NAMES = {
    "Chrome": re.compile(r'application\s+"chrome"'),
    "Edge": re.compile(r'application\s+"edge"'),
}
_DRIVING_PATTERNS = tuple(
    re.compile(pattern)
    for pattern in (
        r"\bset\s+url\b",
        r"\bmake\s+new\s+tab\b",
        r"\bset\s+(?:active|current)\s+tab\b",
        r"\bclose\b",
        r"\breload\b",
        r"\bgo\s+(?:back|forward)\b",
        r"\bexecute\b[^\n]*\bjavascript\b",
        r"\bdo\s+javascript\b",
    )
)
_WINDOW_ID_REFERENCE = re.compile(r"\bwindow\s+id\b")


def browsers_driven_without_a_window_id(script_content: str) -> List[str]:
    """Return the browsers a script navigates or scripts without naming a window id, as `Safari`, `Chrome`, or `Edge`."""

    lowered = (script_content or "").lower()
    if _WINDOW_ID_REFERENCE.search(lowered):
        return []
    if not any(pattern.search(lowered) for pattern in _DRIVING_PATTERNS):
        return []
    browsers = [name for name, markers in _NAMED_BROWSER_MARKERS if any(marker in lowered for marker in markers)]
    for name, pattern in _SHORT_APPLICATION_NAMES.items():
        if name not in browsers and pattern.search(lowered):
            browsers.append(name)
    return browsers


def build_window_exists_script(owner_name: str, window_id: int) -> str:
    """Build a script that reports whether a window still exists, without launching or activating the browser."""

    return f'''
if application "{owner_name}" is running then
    tell application "{owner_name}" to return (exists window id {int(window_id)}) as text
end if
return "false"
'''


async def pinned_window_exists(target) -> Optional[bool]:
    """Return True or False when the pinned window can be checked, or None when the check could not be made."""

    from api.services.agent_processing.tools.direct_application_interactions.browser_automation.browser_runtime import (
        run_applescript,
    )
    from api.services.agent_processing.tools.direct_application_interactions.browser_automation.browser_window_capture_target import (
        window_capture_owner_name,
    )

    try:
        owner_name = window_capture_owner_name(target.browser)
    except (KeyError, ValueError):
        return None
    success, stdout, _stderr = await run_applescript(build_window_exists_script(owner_name, int(target.window_id)), timeout_s=10.0)
    if not success:
        return None
    reply = (stdout or "").strip().lower()
    if reply == "true":
        return True
    if reply == "false":
        return False
    return None


async def find_pinned_window_to_steer_toward(script_content: str) -> Optional[Tuple[str, int]]:
    """Return `(browser, window_id)` when the script should address the task's live automation window, otherwise None."""

    from api.services.agent_processing.tools.direct_application_interactions.browser_automation.browser_pinned_target import (
        pinned_browser_target,
    )

    for browser in browsers_driven_without_a_window_id(script_content):
        target = pinned_browser_target(browser)
        if target is None or target.window_id is None:
            continue
        if await pinned_window_exists(target) is True:
            return target.browser, int(target.window_id)
    return None


def build_pinned_window_steer_message(browser: str, window_id: int) -> str:
    """Explain how to rewrite the script, naming the window to use."""

    return (
        f"This script drives {browser}'s frontmost window (window 1, the front window, or the active tab without naming a window), "
        "which is usually the user's own window and tab, so their page would change under them. "
        f"This task already has a dedicated Basil automation window: {browser} window id {int(window_id)}. "
        f"Address it explicitly, for example `set t to active tab of window id {int(window_id)}`, and the script will run without touching the user's tabs or taking focus. "
        "If the user asked you to work in one of their own windows, name that window by its `window id` instead. "
        "If a window has to be brought to the front, say so by using `activate`, which follows the user's Browser Automation setting."
    )


def pinned_window_prompt_note() -> str:
    """Return a line for a script-writing prompt naming the task's automation window, or an empty string when there is none."""

    from api.services.agent_processing.tools.direct_application_interactions.browser_automation.browser_pinned_target import (
        pinned_browser_target,
    )

    try:
        target = pinned_browser_target()
    except Exception:
        return ""
    if target is None or target.window_id is None:
        return ""
    return (
        f"\n\nBrowser window: this task has a dedicated Basil automation window, {target.browser} window id {int(target.window_id)}. "
        f"When the script drives a browser, address that window by id (for example `active tab of window id {int(target.window_id)}`) "
        "and never use `window 1`, `front window`, or an unqualified `active tab`, which act on the user's own window."
    )
