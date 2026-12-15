"""Canonical external-reference, file-path, URL, and contact-identity normalization shared across checklist refs, To-Do sources/references, contacts, and turn context."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Optional, Tuple
from urllib.parse import urlsplit, urlunsplit

_SYSTEM_ALIASES = {
    "local_file": "file",
    "filesystem": "file",
    "file_path": "file",
    "path": "file",
    "apple_mail": "mail",
    "email": "mail",
    "outlook": "mail",
    "web": "url",
    "link": "url",
    "http": "url",
    "https": "url",
    "twitter": "x",
}

_CONNECTOR_PREFIX_SYSTEMS = (
    ("gmail", "gmail"),
    ("slack", "slack"),
    ("whatsapp", "whatsapp"),
    ("speakeasy", "speakeasy"),
    ("linear", "linear"),
    ("jira", "jira"),
    ("github", "github"),
    ("notion", "notion"),
    ("imessage", "imessage"),
    ("outlook", "mail"),
    ("apple mail", "mail"),
    ("calendar", "calendar"),
    ("google calendar", "calendar"),
)

_REF_KIND_DECOMPOSITION = {
    "gmail_thread": ("gmail", "thread"),
    "gmail_message": ("gmail", "message"),
    "mail_thread": ("mail", "thread"),
    "email_thread": ("mail", "thread"),
    "speakeasy_request": ("speakeasy", "request"),
    "whatsapp_chat": ("whatsapp", "thread"),
    "whatsapp_thread": ("whatsapp", "thread"),
    "whatsapp_message": ("whatsapp", "message"),
    "slack_thread": ("slack", "thread"),
    "slack_channel": ("slack", "channel"),
    "slack_dm": ("slack", "dm"),
    "slack_message": ("slack", "message"),
    "linear_issue": ("linear", "issue"),
    "jira_issue": ("jira", "issue"),
    "github_issue": ("github", "issue"),
    "github_pr": ("github", "pr"),
    "notion_page": ("notion", "page"),
    "x_post": ("x", "post"),
    "imessage_chat": ("imessage", "thread"),
    "imessage_thread": ("imessage", "thread"),
}

_DEFAULT_REF_KIND_BY_SYSTEM = {
    "file": "path",
    "url": "url",
    "gmail": "thread",
    "mail": "thread",
    "slack": "thread",
    "whatsapp": "thread",
    "imessage": "thread",
    "speakeasy": "request",
    "linear": "issue",
    "jira": "issue",
    "github": "issue",
    "notion": "page",
    "calendar": "event",
    "x": "post",
}

_GENERIC_REF_KINDS = frozenset({"", "source", "record", "item", "ref", "reference"})

_PERSONAL_EMAIL_DOMAINS = frozenset(
    {
        "gmail.com",
        "googlemail.com",
        "icloud.com",
        "me.com",
        "mac.com",
        "outlook.com",
        "hotmail.com",
        "live.com",
        "msn.com",
        "yahoo.com",
        "ymail.com",
        "aol.com",
        "proton.me",
        "protonmail.com",
        "fastmail.com",
        "hey.com",
        "pm.me",
        "gmx.com",
    }
)

_ANGLE_EMAIL_RE = re.compile(
    r"([A-Za-z][A-Za-z0-9 .,'-]{1,60})?\s*<\s*([A-Za-z0-9._%+-]+)\s*@\s*([A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>"
)
_PLAIN_EMAIL_RE = re.compile(
    r"([A-Za-z0-9._%+-]+)\s*@\s*([A-Za-z0-9.-]+\.[A-Za-z]{2,})"
)


@dataclass(frozen=True)
class CanonicalExternalRef:
    source_system: str
    ref_kind: str
    external_id: str
    source_scope: str
    canonical_key: str
    display_label: str
    open_url: str


def canonicalize_local_file_path(raw_path: str) -> str:
    """Normalize a local file or folder path into a consistent cross-surface key."""
    cleaned = (raw_path or "").strip()
    if not cleaned:
        return ""
    if cleaned.lower().startswith("file://"):
        cleaned = urlsplit(cleaned).path
    expanded = os.path.expanduser(cleaned)
    try:
        resolved = os.path.realpath(expanded) if os.path.isabs(expanded) else os.path.normpath(expanded)
    except Exception:
        resolved = os.path.normpath(expanded)
    return resolved.replace("\\", "/").lower()


def canonicalize_url(raw_url: str) -> str:
    """Normalize an HTTP(S) URL by lowercasing scheme/host and trimming trailing slash and fragment."""
    cleaned = (raw_url or "").strip()
    if not cleaned:
        return ""
    try:
        parts = urlsplit(cleaned)
    except Exception:
        return cleaned
    scheme = (parts.scheme or "https").lower()
    netloc = (parts.netloc or "").lower()
    path = parts.path.rstrip("/") or "/"
    return urlunsplit((scheme, netloc, path, parts.query, ""))


def normalize_source_system_and_kind(source_system: str, ref_kind: str = "") -> Tuple[str, str]:
    """Collapse connector-prefixed systems (e.g. 'Gmail - Baobab', 'gmail_baobab') and prefixed ref kinds (e.g. 'gmail_thread', 'speakeasy_request') onto one canonical (system, kind) pair."""
    sys_raw = (source_system or "").strip().lower()
    kind_raw = (ref_kind or "").strip().lower()

    sys_clean = _SYSTEM_ALIASES.get(sys_raw, sys_raw)
    if sys_clean and sys_clean not in _DEFAULT_REF_KIND_BY_SYSTEM:
        for prefix, canonical_sys in _CONNECTOR_PREFIX_SYSTEMS:
            if (
                sys_clean == prefix
                or sys_clean.startswith(f"{prefix} ")
                or sys_clean.startswith(f"{prefix}-")
                or sys_clean.startswith(f"{prefix}_")
                or sys_clean.startswith(f"{prefix}:")
            ):
                sys_clean = canonical_sys
                break

    if kind_raw in _REF_KIND_DECOMPOSITION:
        inferred_sys, inferred_kind = _REF_KIND_DECOMPOSITION[kind_raw]
        if not sys_clean or sys_clean in ("external", "source", inferred_sys):
            return (inferred_sys, inferred_kind)
        return (sys_clean, inferred_kind)

    if not sys_clean:
        sys_clean = "external"

    if kind_raw.startswith(f"{sys_clean}_"):
        stripped = kind_raw[len(sys_clean) + 1 :]
        if stripped:
            kind_raw = stripped

    if kind_raw in _GENERIC_REF_KINDS:
        kind_clean = _DEFAULT_REF_KIND_BY_SYSTEM.get(sys_clean, "record")
    else:
        kind_clean = kind_raw

    return (sys_clean, kind_clean)


def infer_ref_kind(source_system: str, ref_kind: str = "") -> str:
    """Resolve generic/missing ref kinds into canonical system-specific ref kinds."""
    _, kind_clean = normalize_source_system_and_kind(source_system, ref_kind)
    return kind_clean


def normalize_external_canonical_key(
    *,
    source_system: str,
    ref_kind: str,
    external_id: str,
    source_scope: str = "",
) -> str:
    """Build a canonical key shared by checklist refs, To-Do sources, and To-Do file references."""
    sys_clean, kind_clean = normalize_source_system_and_kind(source_system, ref_kind)
    ext_clean = (external_id or "").strip()
    scope_clean = (source_scope or "").strip().lower()

    if sys_clean == "file":
        kind_clean = "path"
        ext_clean = canonicalize_local_file_path(ext_clean)
        scope_clean = ""
    elif sys_clean == "url" or ext_clean.lower().startswith(("http://", "https://")):
        if sys_clean in ("external", "url", "source"):
            sys_clean = "url"
            kind_clean = "url"
            ext_clean = canonicalize_url(ext_clean)
            scope_clean = ""

    if scope_clean:
        return f"{sys_clean}:{scope_clean}:{kind_clean}:{ext_clean}"
    return f"{sys_clean}:{kind_clean}:{ext_clean}"


def normalize_external_ref(
    *,
    source_system: str,
    ref_kind: str = "",
    external_id: str,
    source_scope: str = "",
    label: str = "",
    open_url: str = "",
) -> Optional[CanonicalExternalRef]:
    """Normalize an external anchor into its canonical key, system, kind, and display label."""
    ext_raw = (external_id or "").strip()
    if not ext_raw:
        return None
    sys_clean, kind_clean = normalize_source_system_and_kind(source_system, ref_kind)
    if sys_clean == "external" and ext_raw.lower().startswith(("http://", "https://")):
        sys_clean = "url"
        kind_clean = "url"
    canonical_key = normalize_external_canonical_key(
        source_system=sys_clean,
        ref_kind=kind_clean,
        external_id=ext_raw,
        source_scope=source_scope,
    )
    clean_label = (label or "").strip()
    if not clean_label:
        if sys_clean == "file":
            path_part = ext_raw[7:] if ext_raw.lower().startswith("file://") else ext_raw
            clean_label = os.path.basename(path_part.rstrip("/\\")) or ext_raw
        else:
            clean_label = canonical_key
    clean_open_url = (open_url or "").strip()
    if not clean_open_url and sys_clean == "url":
        clean_open_url = canonicalize_url(ext_raw)
    return CanonicalExternalRef(
        source_system=sys_clean,
        ref_kind=kind_clean,
        external_id=ext_raw,
        source_scope=(source_scope or "").strip(),
        canonical_key=canonical_key,
        display_label=clean_label[:200],
        open_url=clean_open_url,
    )


def sanitize_contact_identity(raw_name: str, raw_email: str) -> Tuple[str, str]:
    """Extract a clean (display_name, email) pair even when legacy contact_relationships rows contain pasted headers or whitespace around '@'."""
    name_in = " ".join((raw_name or "").split()).strip()
    email_in = (raw_email or "").strip()

    clean_email = ""
    extracted_name = ""

    angle_match = _ANGLE_EMAIL_RE.search(email_in)
    if angle_match:
        candidate_name = " ".join((angle_match.group(1) or "").split()).strip(" \"'<>")
        if candidate_name and "@" not in candidate_name and len(candidate_name) <= 60:
            extracted_name = candidate_name
        clean_email = f"{angle_match.group(2).strip()}@{angle_match.group(3).strip()}".lower()
    else:
        plain_match = _PLAIN_EMAIL_RE.search(email_in)
        if plain_match:
            clean_email = f"{plain_match.group(1).strip()}@{plain_match.group(2).strip()}".lower()

    clean_name = name_in
    if len(clean_name) > 80 or "\n" in (raw_name or ""):
        clean_name = clean_name[:80].strip()
    if not clean_name:
        clean_name = extracted_name or clean_email
    if not clean_name and email_in:
        clean_name = " ".join(email_in.split())[:80].strip()

    return (clean_name, clean_email)


def extract_non_personal_domain(email: str) -> Optional[str]:
    """Return a normalized corporate domain from an email address, excluding consumer webmail providers."""
    _, clean_email = sanitize_contact_identity("", email)
    if not clean_email or "@" not in clean_email:
        return None
    domain = clean_email.rsplit("@", 1)[-1].strip().strip(">").lower()
    if not domain or "." not in domain or " " in domain:
        return None
    if domain in _PERSONAL_EMAIL_DOMAINS:
        return None
    return domain
