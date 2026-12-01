from datetime import datetime, timezone

import pytest

from api.services.voice_mode import session_support as support


@pytest.mark.parametrize(
    "spoken",
    ["Stop", "stop.", "Hey Basil, stop", "Okay Basil stop talking please", "THAT'S ENOUGH", "that\u2019s enough", "Shut up", "hold on", "be quiet!"],
)
def test_stop_commands_are_recognized_through_filler_and_punctuation(spoken):
    assert support.is_stop_command(spoken)


@pytest.mark.parametrize("spoken", ["", "stop the report from running", "please keep going", "don't stop", "what is a bus stop", "stopping"])
def test_ordinary_speech_is_not_a_stop_command(spoken):
    assert not support.is_stop_command(spoken)


def test_normalize_command_collapses_noise_and_tolerates_none():
    assert support.normalize_command("  Hey,   Basil!!  Yes   please. ") == "yes"
    assert support.normalize_command(None) == ""
    assert support.normalize_command("Okay Basil stop") == "stop"


@pytest.mark.parametrize("spoken", ["Yes", "yeah.", "Hey Basil, go ahead", "Yes, cancel it", "that's right", "do it please"])
def test_explicit_yes_answers(spoken):
    assert support.confirmation_answer(spoken) is True


@pytest.mark.parametrize("spoken", ["No", "nope", "never mind", "Nevermind.", "don't", "keep it", "Not now", "no thanks"])
def test_explicit_no_answers(spoken):
    assert support.confirmation_answer(spoken) is False


@pytest.mark.parametrize("spoken", ["maybe", "yes but only the second one", "what task is that", "", "cancel the other one instead"])
def test_anything_else_is_not_a_confirmation(spoken):
    assert support.confirmation_answer(spoken) is None


@pytest.mark.parametrize("spoken", ["approve it", "Approve the action", "I approve", "deny that", "deny it", "reject it", "decline", "allow it", "allow that", "approval please"])
def test_approval_attempts_are_detected(spoken):
    assert support.is_approval_attempt(spoken)


@pytest.mark.parametrize("spoken", ["what is the weather", "that sounds approximate", "", "disapprove of this tone"])
def test_non_approval_speech_is_not_flagged(spoken):
    assert not support.is_approval_attempt(spoken)
    assert not support.is_approval_attempt(None)


def test_shadow_record_rounds_truncates_and_keeps_nulls():
    stamp = datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc)
    record = support.shadow_record(
        score=0.123456789, speaker_decision="accepted", text="t" * 900, addressed=True, action="converse", mode="ambient", now=stamp
    )
    assert record == {
        "ts": "2026-11-27T12:00:00+00:00",
        "speaker_score": 0.1235,
        "speaker_decision": "accepted",
        "text": "t" * support.SHADOW_TEXT_LIMIT,
        "addressed": True,
        "action": "converse",
        "mode": "ambient",
    }
    empty = support.shadow_record(score=None, speaker_decision="rejected", text=None, addressed=False, action="ignore", mode="wake_word")
    assert empty["speaker_score"] is None and empty["text"] is None and empty["ts"]


def test_every_spoken_line_is_non_empty_plain_text():
    for name in ("APPROVAL_REFUSAL_TEXT", "GENERIC_ERROR_TEXT", "PARKED_TEXT", "NOTHING_PARKED_TEXT", "PAUSED_TEXT", "ENDING_TEXT"):
        value = getattr(support, name)
        assert value.strip() and "`" not in value and "*" not in value
