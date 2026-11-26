"""The words a connected-service call is about to send, laid out for the approval card.

An approval for a call such as sending a message or an email is stored with a short text form of the command, which cuts long arguments off. The person approving needs to read what would actually be sent, so this module picks the recipient, subject and body out of the call's arguments and returns them as labeled, bounded fields. The same list is stored in the approval's ``render_context``, sent in the live event and kept on the recorded transcript card.

Two sources feed it. The call's own arguments give the recipient, subject and message when the call carries them; those are what will actually be sent. The agent can also hand over ``details``, the text it wants the person to read, which matters most when the arguments do not carry the text (sending a saved draft takes only the draft's id, recipients and subject). The agent's text is shown under its own label so it is never mistaken for something Basil checked. A call with neither has no preview and the card is unchanged.
"""

from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

MAX_PREVIEW_FIELDS = 6
MAX_PREVIEW_VALUE_CHARS = 8000
AGENT_LABEL = "From the agent"
AGENT_SOURCE = "agent"
MAX_PREVIEW_LIST_ITEMS = 25

# Label shown to the person, then the argument names that can fill it, most specific first. Names are compared without case or underscores, so ``htmlBody``, ``html_body`` and ``HTMLBODY`` are the same name.
_FIELDS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("To", ("to", "recipient", "recipients", "channel", "chat", "chatjid", "jid", "phonenumber")),
    ("Cc", ("cc",)),
    ("Bcc", ("bcc",)),
    ("Subject", ("subject", "title")),
    ("Message", ("body", "message", "text", "content", "comment", "caption", "htmlbody")),
)


def _normalized(name: str) -> str:
    return name.replace("_", "").replace("-", "").lower()


def _as_text(value: Any) -> Optional[str]:
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)):
        items = [item.strip() for item in value[:MAX_PREVIEW_LIST_ITEMS] if isinstance(item, str) and item.strip()]
        return ", ".join(items) or None
    return None


def _argument_entries(arguments: Any) -> List[Dict[str, Any]]:
    if not isinstance(arguments, Mapping):
        return []
    by_name: Dict[str, Any] = {}
    for key, value in arguments.items():
        if isinstance(key, str):
            by_name.setdefault(_normalized(key), value)
    preview: List[Dict[str, Any]] = []
    for label, names in _FIELDS:
        text = next((found for found in (_as_text(by_name[name]) for name in names if name in by_name) if found), None)
        if text is None:
            continue
        preview.append({"label": label, "value": text[:MAX_PREVIEW_VALUE_CHARS], "truncated": len(text) > MAX_PREVIEW_VALUE_CHARS})
        if len(preview) >= MAX_PREVIEW_FIELDS - 1:
            break
    return preview


def build_content_preview(arguments: Any, details: Any = None) -> Optional[List[Dict[str, Any]]]:
    """Labeled values for an approval card, or None when there is nothing to show. Each entry is ``{"label", "value", "truncated"}``; the agent's own text also has ``"source": "agent"``."""
    preview = _argument_entries(arguments)
    text = details.strip() if isinstance(details, str) else ""
    already_shown = any(entry["label"] == "Message" and entry["value"].strip() == text for entry in preview)
    if text and not already_shown:
        preview.append({"label": AGENT_LABEL, "value": text[:MAX_PREVIEW_VALUE_CHARS], "truncated": len(text) > MAX_PREVIEW_VALUE_CHARS, "source": AGENT_SOURCE})
    return preview or None
