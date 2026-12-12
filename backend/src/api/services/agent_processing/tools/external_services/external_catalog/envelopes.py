"""JSON envelope helpers for external_catalog responses."""

from __future__ import annotations

import json
from typing import Any, Dict


def make_external_catalog_invalid_arguments(message: str) -> Dict[str, Any]:
    return {
        "ok": False,
        "error": {
            "kind": "invalid_arguments",
            "message": message,
            "retryable": False,
            "user_action_required": None,
            "raw": {},
        },
    }


def make_external_catalog_schema_required(
    tool_name: str,
    connection_id: str,
    input_schema: Dict[str, Any],
) -> Dict[str, Any]:
    """Corrective envelope: the model must see the tool's parameter schema first.

    Returned by the dispatcher's schema-surfacing guard when a parameterized
    tool is called before its input schema has been surfaced this run. It is a
    self-correcting handshake, not a dispatch failure: the ``input_schema`` is
    carried in ``raw`` so the model can re-issue ``action='call_tool'`` with
    valid arguments, and ``retryable`` is ``True`` because the immediate retry
    is expected to proceed.
    """
    return {
        "ok": False,
        "error": {
            "kind": "schema_required",
            "message": (
                f"Before calling '{tool_name}', inspect its parameter schema (provided in "
                "raw.input_schema) and re-issue action='call_tool' with arguments valid "
                "against it. Prefer the most specific structured parameter you hold a value "
                "for over free-text search."
            ),
            "retryable": True,
            "user_action_required": None,
            "raw": {
                "connection_id": connection_id,
                "tool_name": tool_name,
                "input_schema": input_schema,
            },
        },
    }


def make_external_catalog_auth_unavailable(token_outcome) -> Dict[str, Any]:
    """Return an accurate auth blocker without calling the remote MCP server."""
    kind = getattr(token_outcome, "kind", "auth_unavailable")
    message = getattr(token_outcome, "message", None) or "Basil could not retrieve credentials for this external service."
    action = getattr(token_outcome, "user_action_required", None)
    return {
        "ok": False,
        "error": {
            "kind": "auth_unavailable" if kind in {"token_missing", "client_unavailable", "token_response_timeout", "token_request_canceled", "token_resolution_error"} else kind,
            "message": message,
            "retryable": kind in {"client_unavailable", "token_response_timeout", "token_request_canceled", "token_resolution_error"},
            "user_action_required": action,
            "raw": {"token_outcome": kind},
        },
    }


def make_external_catalog_needs_reconnect(friendly_name: str) -> Dict[str, Any]:
    """Credentials for this connection were rejected and Basil's check just now did not clear them; skip the Keychain read and the remote call."""
    return {
        "ok": False,
        "error": {
            "kind": "auth_expired",
            "message": f"{friendly_name} rejected Basil's saved credentials earlier, and Basil's check just now could not clear that, so it needs to be reconnected.",
            "retryable": False,
            "user_action_required": f"Reconnect {friendly_name} in Settings → Connections.",
            "raw": {"known_status": "needs_reconnect"},
        },
    }


def make_external_catalog_not_found(message: str) -> Dict[str, Any]:
    return {
        "ok": False,
        "error": {
            "kind": "not_found",
            "message": message,
            "retryable": False,
            "user_action_required": None,
            "raw": {},
        },
    }


def make_external_catalog_permission_denied(tool_name: str, reason: str) -> Dict[str, Any]:
    """Inline envelope to avoid dragging error_normalizer's import path
    into this hot module; same shape as
    ``error_normalizer.make_permission_denied``."""
    return {
        "ok": False,
        "error": {
            "kind": "permission_denied",
            "message": f"Local policy refused dispatch of '{tool_name}': {reason}",
            "retryable": False,
            "user_action_required": (
                "Adjust this tool's policy in Settings → Connections, "
                "or approve the request next time it is offered."
            ),
            "raw": {},
        },
    }


def make_external_catalog_explanation_required(tool_name: str) -> Dict[str, Any]:
    """Corrective envelope: the approval card must say what the call does before the user is asked.

    A self-correcting handshake like the schema guard, not a denial: nothing was shown to the user and nothing was refused, and the immediate repeat with ``purpose`` is expected to proceed.
    """
    return {
        "ok": False,
        "error": {
            "kind": "explanation_required",
            "message": (
                f"'{tool_name}' needs the user's approval, and the approval card must say what it does. "
                "Call external_catalog again with the same connection_id, tool_name and arguments, and add `purpose` beside them, "
                "not inside arguments: one or two plain sentences on what this call does and why. "
                "The user was not asked yet and nothing was denied."
            ),
            "retryable": True,
            "user_action_required": None,
            "raw": {"tool_name": tool_name},
        },
    }


def make_external_catalog_not_attributed(tool_name: str) -> Dict[str, Any]:
    """Refusal for a restoration tool when Basil has no record of making the change it would reverse."""
    return {
        "ok": False,
        "error": {
            "kind": "not_attributed",
            "message": (
                f"'{tool_name}' was not run. Basil has no record of making the change it would reverse, "
                "so the user or another app most likely made it, possibly while this task was working. "
                "Leave it as it is and continue from the current state of the mailbox. "
                "Only if the user explicitly asked in this conversation for this specific change to be reversed, "
                "call again with userRequested set to true."
            ),
            "retryable": False,
            "user_action_required": None,
            "raw": {"tool_name": tool_name},
        },
    }


def make_external_catalog_voice_guidance(tool_name: str, guidance: str) -> Dict[str, Any]:
    """Corrective result for the first draft of a run: carries the user's writing voice, and nothing was created."""
    return {
        "ok": False,
        "error": {
            "kind": "voice_guidance_required",
            "message": (
                f"'{tool_name}' was not run and nothing was created. Before drafting, here is how this user writes. "
                f"Rewrite the body to match, then call '{tool_name}' again with the same arguments and the new body.\n{guidance}"
            ),
            "retryable": True,
            "user_action_required": None,
            "raw": {"tool_name": tool_name},
        },
    }


def encode_external_catalog_envelope(envelope: Dict[str, Any]) -> str:
    """JSON-encode an envelope for return to LangChain."""
    return json.dumps(envelope, ensure_ascii=False)
