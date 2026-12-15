"""Plain-language explanations for a conversation reply that an API model provider refused.

A provider error reaches the conversation as a Python exception whose text is a raw JSON blob. This module names the provider, says what is wrong, and says what to do about it, using the same failure categories the API key check uses (`classify_provider_error`). It speaks only for a failure that clearly came from one of the three API providers, so a local-model or internal error keeps its existing message.
"""

from __future__ import annotations

from typing import Dict, Optional

from api.core.models.models_registry import get_model
from api.core.services.api_key_validation import classify_provider_error

_PROVIDER_NAMES: Dict[str, str] = {"google": "Google", "gemini": "Google", "anthropic": "Anthropic", "openai": "OpenAI"}
_BILLING_PAGES: Dict[str, str] = {
    "Google": "https://ai.studio/projects",
    "Anthropic": "https://console.anthropic.com/settings/billing",
    "OpenAI": "https://platform.openai.com/settings/organization/billing",
}
_SDK_MODULE_PROVIDERS = (("google.", "Google"), ("anthropic", "Anthropic"), ("openai", "OpenAI"))


def _provider_name(exc: BaseException, model_id: Optional[str]) -> Optional[str]:
    """The provider behind the failure, from the model's registry entry, or from the SDK that raised the error."""
    config = get_model(model_id) if model_id else None
    provider = str((config or {}).get("provider") or "").lower()
    if provider in _PROVIDER_NAMES:
        return _PROVIDER_NAMES[provider]
    for exception_type in type(exc).__mro__:
        module = getattr(exception_type, "__module__", "") or ""
        for prefix, name in _SDK_MODULE_PROVIDERS:
            if module.startswith(prefix):
                return name
    # The model wrapper re-raises as a RuntimeError that keeps the SDK error as its cause or context.
    inner = exc.__cause__ or exc.__context__
    return _provider_name(inner, None) if inner is not None else None


def plain_model_failure_message(exc: BaseException, model_id: Optional[str]) -> Optional[str]:
    """A sentence or two a person can act on for a provider failure, or None when the failure is not a recognized provider problem.

    The wrapped model error is classified from its message and from the SDK error behind it, so a 402 from Google that the model wrapper re-raised as a RuntimeError is still read as the billing problem it is.
    """
    provider = _provider_name(exc, model_id)
    if provider is None:
        return None
    config = get_model(model_id) if model_id else None
    model_name = str((config or {}).get("display_name") or model_id or "the selected model")
    category = classify_provider_error(exc)
    inner = exc.__cause__ or exc.__context__
    if category == "unknown" and inner is not None:
        category = classify_provider_error(inner)
    if category == "no_credit":
        return (
            f"{provider} refused this reply because the account behind your {provider} API key has no credit left. "
            f"Add credit on {provider}'s billing page ({_BILLING_PAGES[provider]}), then send your message again. Your message was saved."
        )
    if category == "invalid_key":
        return (
            f"{provider} rejected your {provider} API key. Replace it in Settings under Models, then send your message again. Your message was saved."
        )
    if category == "rate_limited":
        return f"{provider} is limiting requests right now. Wait a minute, then send your message again. Your message was saved."
    if category == "model_access":
        return (
            f"Your {provider} API key cannot use {model_name}. Check that the key's project has access to it, or choose another model. "
            "Your message was saved."
        )
    if category == "network":
        return f"Basil could not reach {provider}. Check your internet connection, VPN, or firewall, then send your message again. Your message was saved."
    return None
