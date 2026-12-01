"""A structured model call is sized by the model, not by a number chosen for one machine."""

from types import SimpleNamespace

from api.core.models.structured_call_budget import CEILING_CALL_SECONDS, FLOOR_CALL_SECONDS, structured_call_seconds, structured_output_tokens


def test_the_output_budget_is_what_the_model_declares_and_the_repository_default_otherwise():
    assert structured_output_tokens(SimpleNamespace(max_output_tokens=16000)) == 16000
    assert structured_output_tokens(object()) == 4096


def test_the_call_time_scales_with_the_output_budget_between_a_floor_and_the_voice_turn_limit():
    assert structured_call_seconds(96) == FLOOR_CALL_SECONDS == 15.0
    assert FLOOR_CALL_SECONDS < structured_call_seconds(1800) < CEILING_CALL_SECONDS
    assert structured_call_seconds(128000) == CEILING_CALL_SECONDS == 120.0
    assert structured_call_seconds(1800) < structured_call_seconds(2400)
