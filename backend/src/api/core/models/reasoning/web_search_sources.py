"""Shared rendering of the sources a provider's native web search cited.

Claude and Gemini both ground answers with the provider's own search tool and append the pages they cited, so every provider shows the same block under a reply.
"""

from __future__ import annotations

from typing import Iterable

SOURCES_HEADING = "**📚 Sources:**"
MAX_SOURCES = 5


def web_source_link(title: str, uri: str) -> str:
    """Return one markdown link, replacing brackets in the title so they cannot end the link text early."""
    return f"[{title.replace('[', '(').replace(']', ')')}]({uri})"


def format_sources_section(sources: Iterable[str]) -> str:
    """Return the sources block to append to a reply, or an empty string when there are none.

    Each entry is the text of one bullet. Repeats collapse to one bullet and at most ``MAX_SOURCES`` are shown to avoid clutter.
    """
    unique = list(dict.fromkeys(source for source in sources if source))[:MAX_SOURCES]
    if not unique:
        return ""
    bullets = "".join(f"• {source}\n" for source in unique)
    return f"\n\n{SOURCES_HEADING}\n{bullets}"
