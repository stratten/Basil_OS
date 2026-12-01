"""A running command's latest output line, reported to the run's status while the command is still going.

``run_shell_process`` returns a command's output only when it ends, so a command that takes a while looks identical to a stuck one. This keeps the newest line and a line count, and passes them on at a measured pace so the status strip can say what the command is printing.
"""

from __future__ import annotations

import re
import time
from typing import Callable, Optional

_ANSI_ESCAPE_PATTERN = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
_LINE_BREAKS = re.compile(r"\r\n|\r|\n")
MAX_PREVIEW_LINE_CHARS = 160
DEFAULT_PUBLISH_INTERVAL_SECONDS = 5.0

Publish = Callable[[str, int], None]
Redact = Callable[[str], str]


class LiveOutputPreview:
    """Collects a command's output as it arrives and publishes ``(latest_line, line_count)`` at most once per interval, and only when something new was printed."""

    def __init__(
        self,
        publish: Publish,
        *,
        redact: Optional[Redact] = None,
        interval_seconds: float = DEFAULT_PUBLISH_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._publish = publish
        self._redact = redact
        self._interval_seconds = interval_seconds
        self._clock = clock
        self._partial = ""
        self._latest_line = ""
        self._line_count = 0
        self._published_signature: Optional[tuple[str, int]] = None
        self._last_published_at: Optional[float] = None

    @property
    def latest_line(self) -> str:
        return self._latest_line

    @property
    def line_count(self) -> int:
        return self._line_count

    def feed(self, text: str) -> None:
        """Take the next piece of output. Never raises, because a failure to preview must not disturb the command."""
        if not text:
            return
        try:
            self._take(text)
            self._publish_if_due()
        except Exception:
            return

    def _take(self, text: str) -> None:
        cleaned = _ANSI_ESCAPE_PATTERN.sub("", text)
        pieces = _LINE_BREAKS.split(self._partial + cleaned)
        # The last piece is a line still being written; every earlier one is complete.
        self._partial = pieces.pop()
        for line in pieces:
            if line.strip():
                self._latest_line = line.strip()
                self._line_count += 1
        if self._partial.strip():
            self._latest_line = self._partial.strip()

    def _publish_if_due(self) -> None:
        if not self._latest_line:
            return
        now = self._clock()
        if self._last_published_at is not None and now - self._last_published_at < self._interval_seconds:
            return
        line = self._latest_line
        if self._redact is not None:
            line = self._redact(line)
        if len(line) > MAX_PREVIEW_LINE_CHARS:
            line = line[: MAX_PREVIEW_LINE_CHARS - 1] + "…"
        signature = (line, self._line_count)
        if signature == self._published_signature:
            return
        self._published_signature = signature
        self._last_published_at = now
        self._publish(line, self._line_count)
