"""Turns Markdown and chat text into plain sentences that sound natural when spoken."""

from __future__ import annotations

import re

_CODE_BLOCK = re.compile(r"```.*?```", re.DOTALL)
_INLINE_CODE = re.compile(r"`([^`]*)`")
_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_LINK = re.compile(r"\[([^\]]+)\]\([^)]*\)")
_URL = re.compile(r"https?://\S+")
_HTML = re.compile(r"<[^>]+>")
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s*", re.MULTILINE)
_BULLET = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+", re.MULTILINE)
_EMPHASIS = re.compile(r"(\*\*|__|\*|~~)")
_TABLE_ROW = re.compile(r"^\s*\|.*\|\s*$", re.MULTILINE)
_RULE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$", re.MULTILINE)
_EMOJI = re.compile("[\U0001F300-\U0001FAFF\U00002600-\U000027BF\U0000FE0F]")
_FILE_PATH = re.compile(r"(?<!\S)(?:~/|/)(?:[\w.\-]+/)+([\w.\-]+)")
_BLANKS = re.compile(r"[ \t]+")
_MANY_NEWLINES = re.compile(r"\n{2,}")
_SENTENCE_BREAK = re.compile(r"(?<=[.!?])[\"')\]]*\s+(?=[\"'(\[]?[A-Z0-9])")

MAX_SENTENCE_CHARACTERS = 280
MIN_SENTENCE_CHARACTERS = 12


def normalize_for_speech(markdown: str) -> str:
    """Return plain text with code, tables, links, and formatting turned into speakable words."""
    text = markdown or ""
    had_code = bool(_CODE_BLOCK.search(text))
    text = _CODE_BLOCK.sub("\n", text)
    had_table = bool(_TABLE_ROW.search(text))
    text = _TABLE_ROW.sub("", text)
    text = _RULE.sub("", text)
    text = _IMAGE.sub("", text)
    text = _LINK.sub(r"\1", text)
    text = _URL.sub("a link", text)
    text = _HTML.sub("", text)
    text = _INLINE_CODE.sub(r"\1", text)
    text = _FILE_PATH.sub(r"the file \1", text)
    text = _HEADING.sub("", text)
    text = _EMPHASIS.sub("", text)
    text = _EMOJI.sub("", text)
    lines: list[str] = []
    for raw in text.splitlines():
        line = _BULLET.sub("", raw).strip()
        if not line:
            lines.append("")
            continue
        if line[-1] not in ".!?:;,":
            line += "."
        lines.append(line)
    text = "\n".join(lines)
    text = _BLANKS.sub(" ", text)
    text = _MANY_NEWLINES.sub("\n", text).strip()
    notes: list[str] = []
    if had_code:
        notes.append("The code is on screen.")
    if had_table:
        notes.append("A table is on screen.")
    if notes:
        text = (text + "\n" + " ".join(notes)).strip()
    return text


def split_sentences(text: str) -> list[str]:
    """Split plain text into sentences no longer than 280 characters, merging fragments under 12 characters."""
    pieces: list[str] = []
    for paragraph in text.split("\n"):
        paragraph = paragraph.strip()
        if not paragraph:
            continue
        pieces.extend(part.strip() for part in _SENTENCE_BREAK.split(paragraph) if part.strip())
    merged: list[str] = []
    carry = ""
    for piece in pieces:
        candidate = f"{carry} {piece}".strip() if carry else piece
        if len(candidate) < MIN_SENTENCE_CHARACTERS:
            carry = candidate
            continue
        merged.append(candidate)
        carry = ""
    if carry:
        if merged:
            merged[-1] = f"{merged[-1]} {carry}"
        else:
            merged.append(carry)
    bounded: list[str] = []
    for sentence in merged:
        bounded.extend(_hard_wrap(sentence))
    return bounded


def spoken_lead(markdown: str, limit: int) -> str:
    """The opening whole sentences of a written answer that fit in about `limit` characters, as plain text. The first sentence is always kept, so a long answer still gets a spoken lead rather than silence."""
    kept: list[str] = []
    used = 0
    for sentence in split_sentences(normalize_for_speech(markdown)):
        if kept and used + len(sentence) + 1 > limit:
            break
        kept.append(sentence)
        used += len(sentence) + 1
    return " ".join(kept)


def _hard_wrap(sentence: str) -> list[str]:
    if len(sentence) <= MAX_SENTENCE_CHARACTERS:
        return [sentence]
    window = sentence[:MAX_SENTENCE_CHARACTERS]
    cut = max(window.rfind(", "), window.rfind("; "), window.rfind(" "))
    if cut < MIN_SENTENCE_CHARACTERS:
        cut = MAX_SENTENCE_CHARACTERS
    head = sentence[:cut].strip().rstrip(",;")
    tail = sentence[cut:].strip(" ,;")
    return [head + "."] + (_hard_wrap(tail) if tail else [])
