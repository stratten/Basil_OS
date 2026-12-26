"""Path layout of a substrate (Companion 2). A path decides which document type it may hold and who may write it."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

PEER_ID_PATTERN = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
ID_PATTERN = r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}"
FILE_NAME_PATTERN = r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}"
PAGE_PATTERN = r"[0-9]{4}"
MAX_PATH_LENGTH = 512

_RULES = (
    ("manifest", re.compile(r"^manifest\.json$"), "envelope"),
    ("peer_card", re.compile(rf"^peers/(?P<peer>{PEER_ID_PATTERN})\.json$"), "envelope"),
    ("heartbeat", re.compile(rf"^heartbeats/(?P<peer>{PEER_ID_PATTERN})\.json$"), "envelope"),
    ("executor_index", re.compile(rf"^index/(?P<executor>{PEER_ID_PATTERN})\.json$"), "envelope"),
    ("task_state", re.compile(rf"^tasks/(?P<task>{ID_PATTERN})/state\.json$"), "envelope"),
    ("turn_page", re.compile(rf"^tasks/(?P<task>{ID_PATTERN})/turns/(?P<page>{PAGE_PATTERN})\.json$"), "envelope"),
    (
        "command",
        re.compile(rf"^inbox/(?P<executor>{PEER_ID_PATTERN})/(?P<issuer>{PEER_ID_PATTERN})/(?P<cmd>{PEER_ID_PATTERN})\.json$"),
        "envelope",
    ),
    ("receipt", re.compile(rf"^receipts/(?P<executor>{PEER_ID_PATTERN})/(?P<cmd>{PEER_ID_PATTERN})\.json$"), "envelope"),
    ("meeting_bundle", re.compile(rf"^meetings/(?P<meeting>{ID_PATTERN})/bundle\.json$"), "envelope"),
    (
        "meeting_bundle",
        re.compile(rf"^meetings/(?P<meeting>{ID_PATTERN})/derived/(?P<peer>{PEER_ID_PATTERN})/bundle\.json$"),
        "envelope",
    ),
    (None, re.compile(rf"^meetings/(?P<meeting>{ID_PATTERN})/files/(?P<name>{FILE_NAME_PATTERN})$"), "raw"),
    (
        None,
        re.compile(rf"^meetings/(?P<meeting>{ID_PATTERN})/derived/(?P<peer>{PEER_ID_PATTERN})/files/(?P<name>{FILE_NAME_PATTERN})$"),
        "raw",
    ),
    ("pairing_offer", re.compile(rf"^offers/(?P<executor>{PEER_ID_PATTERN})\.json$"), "envelope"),
    ("key_grant", re.compile(rf"^keys/(?P<peer>{PEER_ID_PATTERN})/(?P<recipient>{PEER_ID_PATTERN})\.json$"), "envelope"),
    ("snapshot_manifest", re.compile(rf"^snapshots/(?P<peer>{PEER_ID_PATTERN})/{ID_PATTERN}/manifest\.json$"), "reserved"),
)


@dataclass(frozen=True)
class LayoutMatch:
    kind: str  # "envelope", "raw" or "reserved"
    doc_type: Optional[str]
    path_writer_peer_id: Optional[str]  # the peer the path names as writer, when it names one
    expected_doc_id: Optional[str]  # the doc_id the path implies, when it implies one
    executor_peer_id: Optional[str] = None
    task_id: Optional[str] = None
    meeting_id: Optional[str] = None


def is_safe_relative_path(path: object) -> bool:
    """Structural check: relative, forward slashes only, no empty, dot or dot-dot segments."""
    if not isinstance(path, str) or not path or len(path) > MAX_PATH_LENGTH:
        return False
    if path.startswith("/") or "\\" in path or "\x00" in path:
        return False
    return all(segment not in ("", ".", "..") for segment in path.split("/"))


def match_path(path: str) -> Optional[LayoutMatch]:
    """The layout entry for a path, or None when the name is not part of protocol v1 (such as a conflicted copy)."""
    if not is_safe_relative_path(path):
        return None
    for doc_type, pattern, kind in _RULES:
        found = pattern.fullmatch(path)
        if found is None:
            continue
        groups = found.groupdict()
        if groups.get("name") is not None and ".." in groups["name"]:
            return None
        if doc_type == "peer_card" or doc_type == "heartbeat":
            return LayoutMatch(kind, doc_type, groups["peer"], groups["peer"])
        if doc_type == "executor_index":
            return LayoutMatch(kind, doc_type, groups["executor"], groups["executor"], executor_peer_id=groups["executor"])
        if doc_type == "task_state":
            return LayoutMatch(kind, doc_type, None, groups["task"], task_id=groups["task"])
        if doc_type == "turn_page":
            return LayoutMatch(kind, doc_type, None, f"{groups['task']}:{groups['page']}", task_id=groups["task"])
        if doc_type == "command":
            return LayoutMatch(kind, doc_type, groups["issuer"], groups["cmd"], executor_peer_id=groups["executor"])
        if doc_type == "receipt":
            return LayoutMatch(kind, doc_type, groups["executor"], groups["cmd"], executor_peer_id=groups["executor"])
        if doc_type == "meeting_bundle":
            return LayoutMatch(kind, doc_type, groups.get("peer"), groups["meeting"], meeting_id=groups["meeting"])
        if doc_type == "pairing_offer":
            return LayoutMatch(kind, doc_type, groups["executor"], groups["executor"], executor_peer_id=groups["executor"])
        if doc_type == "key_grant":
            return LayoutMatch(kind, doc_type, groups["peer"], groups["recipient"])
        if doc_type == "snapshot_manifest":
            return LayoutMatch(kind, doc_type, groups["peer"], None)
        if doc_type is None:
            return LayoutMatch(kind, None, groups.get("peer"), None, meeting_id=groups["meeting"])
        return LayoutMatch(kind, doc_type, None, None)
    return None
