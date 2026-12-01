"""macOS Accessibility driver for the isolated Basil Validation app's Voice Mode window. It only reads the window's accessibility tree and presses controls by their accessible names, so nothing here guesses coordinates, indexes or titles."""

from __future__ import annotations

import subprocess
import time
from dataclasses import dataclass
from typing import Optional

PROCESS_NAME = "Basil Validation"
WINDOW_NAME = "Voice Mode"

_DUMP_SCRIPT = f'''
tell application "System Events"
  tell process "{PROCESS_NAME}"
    set w to window "{WINDOW_NAME}"
    set es to entire contents of w
    set out to ""
    repeat with e in es
      set r to ""
      set n to ""
      set v to ""
      try
        set r to role of e as string
      end try
      try
        set n to name of e as string
      end try
      try
        set v to value of e as string
      end try
      set out to out & r & (ASCII character 9) & n & (ASCII character 9) & v & linefeed
    end repeat
    return out
  end tell
end tell
'''

_PRESS_SCRIPT = f'''
on run argv
  set wanted to item 1 of argv
  set wantedRole to item 2 of argv
  set exact to item 3 of argv
  tell application "System Events"
    tell process "{PROCESS_NAME}"
      set es to entire contents of window "{WINDOW_NAME}"
      repeat with e in es
        set matched to false
        try
          if (role of e as string) is wantedRole then
            set n to name of e as string
            if exact is "exact" then
              if n is wanted then set matched to true
            else
              if n starts with wanted then set matched to true
            end if
          end if
        end try
        if matched then
          perform action "AXPress" of e
          return "pressed"
        end if
      end repeat
      return "missing"
    end tell
  end tell
end run
'''


@dataclass(frozen=True)
class Element:
    role: str
    name: str
    value: str

    @property
    def text(self) -> str:
        return self.name or self.value


def _osascript(script: str, *arguments: str, timeout: float = 30) -> str:
    result = subprocess.run(["osascript", "-", *arguments], input=script, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "osascript failed")
    return result.stdout


def window_exists() -> bool:
    try:
        _osascript(f'tell application "System Events" to tell process "{PROCESS_NAME}" to get name of window "{WINDOW_NAME}"')
        return True
    except RuntimeError:
        return False


def open_window() -> None:
    """Opens Voice Mode from the status menu by its accessible item name."""
    _osascript(f'tell application "System Events" to tell process "{PROCESS_NAME}" to click menu item "Voice Mode…" of menu 1 of menu bar item 1 of menu bar 2')
    deadline = time.time() + 15
    while time.time() < deadline:
        if window_exists():
            return
        time.sleep(0.3)
    raise RuntimeError("The Voice Mode window did not open")


def elements() -> list[Element]:
    rows: list[Element] = []
    for line in _osascript(_DUMP_SCRIPT).split("\n"):
        parts = line.split("\t")
        if len(parts) == 3:
            rows.append(Element(*(part.strip() for part in parts)))
    return rows


def button_names() -> list[str]:
    return [element.name for element in elements() if element.role == "AXButton"]


def press(name: str) -> bool:
    """Presses the button whose accessible name is exactly `name`."""
    return _osascript(_PRESS_SCRIPT, name, "AXButton", "exact").strip() == "pressed"


def select_radio(name_prefix: str) -> bool:
    """Selects the radio button whose accessible name starts with `name_prefix`."""
    return _osascript(_PRESS_SCRIPT, name_prefix, "AXRadioButton", "prefix").strip() == "pressed"


def texts() -> list[str]:
    """Every visible static text, heading and list text in the window, in tree order, without duplicates that sit next to each other."""
    seen: list[str] = []
    for element in elements():
        if element.role in {"AXStaticText", "AXHeading"} and element.text and (not seen or seen[-1] != element.text):
            seen.append(element.text)
    return seen


def radio_state(name_prefix: str) -> Optional[tuple[str, str]]:
    for element in elements():
        if element.role == "AXRadioButton" and element.name.startswith(name_prefix):
            return element.name, element.value
    return None
