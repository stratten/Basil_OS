"""The words a person-facing message uses for the machine Basil runs on."""

from __future__ import annotations

import sys


def this_machine() -> str:
    """"this Mac" on macOS and "this computer" on Windows and Linux, read when called so a test can change the platform."""
    return "this Mac" if sys.platform == "darwin" else "this computer"


def this_machines_possessive() -> str:
    """"this Mac's" on macOS and "this computer's" on Windows and Linux."""
    return f"{this_machine()}'s"


def a_machine_this_size() -> str:
    """"a Mac this size" on macOS and "a computer this size" on Windows and Linux."""
    return "a Mac this size" if sys.platform == "darwin" else "a computer this size"
