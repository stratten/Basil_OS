"""Turn a setup-agent failure into the payload of an error stream event."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional

from api.core.models.reasoning.local_model_failure import (
    LocalModelFailureKind,
    failure_payload,
    find_local_model_failure,
    recovery_actions,
)
from api.services.agent_processing.lifecycle.execution_graph.agent_loop_model_recovery import AgentRunFlags

_PROVIDER_LABELS = {"anthropic": "Anthropic", "openai": "OpenAI", "google": "Google"}
_CLOUD_FIRST_ACTION_ORDER = ("cloud_or_key", "smaller_model", "retry", "show_logs", "report")


@dataclass
class SetupRunFlags(AgentRunFlags):
    """The recovery middleware's flags, plus whether the setup turn ran on a local model."""

    model_is_local: bool = False


class SetupContextWindowExceeded(RuntimeError):
    """The setup conversation did not fit the model's context window even after Basil trimmed it."""

    def __init__(self, details: Dict[str, Any], *, model_is_local: bool) -> None:
        self.details = dict(details)
        self.model_is_local = model_is_local
        super().__init__(str(details.get("message") or "The setup conversation did not fit the model's context window."))


def _saved_provider_label() -> Optional[str]:
    """The provider whose own API key is saved on this Mac, when there is one."""
    try:
        from api.routes.setup_assistant.model_access_routes import PROVIDER_KEY_CANDIDATES
        from config.api_keys import has_user_key

        provider = next((candidate for candidate in PROVIDER_KEY_CANDIDATES if has_user_key(candidate)), None)
    except Exception:
        return None
    return _PROVIDER_LABELS.get(provider or "")


def _positive_int(value: Any) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def context_window_failure_payload(error: SetupContextWindowExceeded, run_id: Optional[str] = None) -> Dict[str, Any]:
    """Plain-language error payload for a setup turn that could not fit its context window.

    On a local model it is a ``local_model_failure`` whose first action is the cloud route, so the user is steered to a way that works. It never contains prompt or conversation text.
    """

    model = str(error.details.get("model") or "") or "The selected model"
    window = _positive_int(error.details.get("max_tokens"))
    needed = _positive_int(error.details.get("actual_tokens"))
    detail = f"context window of {window or 'unknown'} tokens exceeded (about {needed or 'unknown'} needed) on {model}"
    if error.model_is_local:
        saved_label = _saved_provider_label()
        saved_note = f" Your saved {saved_label} key is ready to use." if saved_label else ""
        message = (
            f"{model} does not have enough working memory on this Mac to run the setup conversation. "
            f"The quickest way to finish setup is Basil Cloud or your own API key.{saved_note} "
            "You can switch back to a local model after setup."
        )
        ordered_actions = sorted(
            recovery_actions(LocalModelFailureKind.CONTEXT_FULL),
            key=lambda action: _CLOUD_FIRST_ACTION_ORDER.index(action["id"]),
        )
    else:
        message = f"The setup conversation grew past what {model} can hold at once. Try again, or choose a model with a larger context window in Settings."
        ordered_actions = recovery_actions(LocalModelFailureKind.INVALID_INPUT)
    return {
        "message": message,
        "run_id": run_id,
        "local_model_failure": {
            "type": "local_model_failure",
            "kind": LocalModelFailureKind.CONTEXT_FULL.value,
            "message": message,
            "detail": detail,
            "retried_at_context": None,
            "actions": ordered_actions,
        },
    }


def setup_error_payload(error: BaseException, run_id: Optional[str] = None) -> Dict[str, Any]:
    """Error-event payload for a failed setup-agent turn.

    A failed local-model decode is described in plain language with its recovery actions under ``local_model_failure``, so the UI can offer them instead of a raw native message.
    A turn that did not fit its context window gets the same treatment with the cloud route first.
    Any other failure keeps the original behavior of reporting its text.
    """

    if isinstance(error, SetupContextWindowExceeded):
        return context_window_failure_payload(error, run_id)
    failure = find_local_model_failure(error)
    if failure is None:
        return {"message": str(error), "run_id": run_id}
    description = failure_payload(failure)
    return {"message": description["message"], "run_id": run_id, "local_model_failure": description}
