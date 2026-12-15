"""A provider that refuses a conversation reply is explained in plain words; anything else keeps its raw text."""

import pytest

from api.services.conversation.model_failure_message import plain_model_failure_message


def _google_client_error(message: str, code: int) -> Exception:
    class ClientError(Exception):
        pass

    ClientError.__module__ = "google.genai.errors"
    error = ClientError(message)
    error.code = code
    return error


def _wrapped(inner: Exception) -> RuntimeError:
    try:
        raise RuntimeError(f"Failed to generate response: {inner}") from inner
    except RuntimeError as outer:
        return outer


def test_depleted_google_credits_are_explained_as_a_billing_problem():
    inner = _google_client_error("402 RESOURCE_EXHAUSTED. {'message': 'Your prepayment credits are depleted.'}", 402)

    message = plain_model_failure_message(_wrapped(inner), "gemini-4-neon")

    assert message is not None
    assert message.startswith("Google refused this reply because the account behind your Google API key has no credit left.")
    assert "https://ai.studio/projects" in message
    assert "Your message was saved." in message
    assert "RESOURCE_EXHAUSTED" not in message


def test_a_rejected_key_names_the_provider_and_points_to_settings():
    inner = _google_client_error("400 INVALID_ARGUMENT. API key not valid. Please pass a valid API key.", 400)

    message = plain_model_failure_message(_wrapped(inner), "gemini-4-neon")

    assert message is not None
    assert message.startswith("Google rejected your Google API key.")
    assert "Settings under Models" in message


def test_a_plain_rate_limit_asks_the_person_to_wait():
    inner = _google_client_error("429 RESOURCE_EXHAUSTED. You exceeded your current quota", 429)

    message = plain_model_failure_message(_wrapped(inner), "gemini-4-neon")

    assert message is not None
    assert message.startswith("Google is limiting requests right now.")


def test_the_provider_comes_from_the_registry_entry_when_the_error_is_a_plain_exception():
    message = plain_model_failure_message(RuntimeError("Error code: 401 - invalid x-api-key"), "claude-sonnet-5-5")

    assert message is not None
    assert message.startswith("Anthropic rejected your Anthropic API key.")


def test_a_missing_model_names_the_model_by_its_display_name():
    message = plain_model_failure_message(RuntimeError("404 model not found"), "gemini-4-neon")

    assert message is not None
    assert "Your Google API key cannot use Gemini 4 Neon." in message


@pytest.mark.parametrize(
    ("error", "model_id"),
    [
        (RuntimeError("model failed"), None),
        (RuntimeError("model failed"), "gemini-4-neon-but-unknown"),
        (RuntimeError("401 unauthorized"), "Qwen-qwen38-27b-ud-q4km"),
        (ConnectionError("Connection refused"), None),
    ],
)
def test_failures_that_are_not_clearly_a_provider_problem_keep_their_raw_text(error, model_id):
    assert plain_model_failure_message(error, model_id) is None
