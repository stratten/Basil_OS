import pytest

from api.services.voice_mode import session as session_module, session_support as support
from api.services.voice_mode.session import PendingSegment

from .support import make_segment, make_task


async def process(harness, text, *, cued=False, during_playback=False, score=None, enrolled=None):
    session = harness.session or harness.build()
    if not hasattr(harness, "scripted"):
        harness.capture_turns()
    harness.recognizer.script.append(text)
    if score is not None:
        harness.gate.enrolled = True if enrolled is None else enrolled
        harness.gate.scores.append(score)
    await session._process_segment(PendingSegment(make_segment(), cued, during_playback))
    await harness.settle()


def log(harness):
    return [(record["action"], record["mode"]) for record in reversed(harness.shadow.read())]


@pytest.mark.parametrize(
    "speaker,cued,during_playback,engaged,ambient_on,route,expected",
    [
        ("reject", True, False, False, False, "unknown", "cued"),
        ("reject", False, False, True, True, "unknown", None),
        ("accept", False, False, False, False, "unknown", None),
        ("accept", False, False, True, False, "unknown", "engaged"),
        ("uncertain", False, False, True, False, "unknown", "engaged"),
        ("no_profile", False, False, True, False, "unknown", "engaged"),
        ("accept", False, False, False, True, "unknown", "ambient"),
        ("uncertain", False, False, False, True, "unknown", None),
        ("no_profile", False, False, False, True, "unknown", None),
        ("accept", False, True, True, True, "speaker", "barge"),
        ("uncertain", False, True, True, True, "headphones", None),
        ("no_profile", False, True, True, False, "headphones", "barge"),
        ("no_profile", False, True, True, False, "speaker", None),
        ("no_profile", False, True, True, False, "unknown", None),
    ],
)
def test_admission_table(harness, speaker, cued, during_playback, engaged, ambient_on, route, expected):
    session = harness.build()
    session._output_route = route
    pending = PendingSegment(make_segment(), cued, during_playback)
    assert session._admission(pending, speaker, engaged, ambient_on) == expected


@pytest.mark.parametrize(
    "speaker,enrolled,ambient_on,during_playback,route,expected",
    [
        ("no_profile", False, True, False, "unknown", "ambient"),
        ("no_profile", False, False, False, "unknown", None),
        ("no_profile", True, True, False, "unknown", None),
        ("uncertain", True, True, False, "unknown", None),
        ("reject", True, True, False, "unknown", None),
        ("no_profile", False, True, True, "speaker", None),
        ("no_profile", False, True, True, "headphones", "barge"),
    ],
)
def test_ambient_needs_no_voiceprint_but_a_voiceprint_still_filters_when_one_exists(harness, speaker, enrolled, ambient_on, during_playback, route, expected):
    session = harness.build()
    session._output_route = route
    pending = PendingSegment(make_segment(), False, during_playback)
    assert session._admission(pending, speaker, False, ambient_on, enrolled) == expected


@pytest.mark.asyncio
async def test_without_a_voiceprint_ambient_speech_is_transcribed_locally_and_checked_for_being_addressed(harness):
    harness.build(entry_mode="ambient")
    harness.gate.enrolled = False
    await process(harness, "what did I do yesterday")
    assert harness.recognizer.transcribe_local_only == [True]
    assert harness.classifier.calls[0].model is harness.models.local
    assert log(harness) == [("orchestrator", "ambient")]
    assert harness.turns == ["what did I do yesterday"]


@pytest.mark.asyncio
async def test_without_a_voiceprint_speech_the_listening_check_rejects_is_never_acted_on(harness):
    harness.build(entry_mode="ambient")
    harness.gate.enrolled = False
    harness.classifier.verdicts.append(False)
    await process(harness, "see you at lunch tomorrow")
    assert harness.turns == [] and [entry[0] for entry in log(harness)] == ["not_addressed"]


@pytest.mark.asyncio
async def test_ambient_speech_passed_over_is_shown_as_heard_and_what_was_acted_on_is_not(harness):
    session = harness.build(entry_mode="ambient")
    harness.gate.enrolled = True

    def transcript():
        return [(line["role"], line["text"], line.get("note")) for line in session._activity.snapshot(thinking=False, question=None)["transcript"]]

    harness.classifier.verdicts.append(False)
    await process(harness, "What have they done in the past week?", score=0.9)
    assert transcript() == [("overheard", "What have they done in the past week?", "Heard, but it didn't sound like a request for Basil")]
    harness.session._engaged_until = 0.0
    await process(harness, "okay then", score=0.9)
    assert transcript()[1] == ("overheard", "okay then", "Heard, but too short to act on")
    harness.session._engaged_until = 0.0
    harness.classifier.verdicts.append(True)
    await process(harness, "what did I do yesterday", score=0.9)
    assert [role for role, _, _ in transcript()].count("overheard") == 2 and transcript()[-1][0] == "user"
    harness.session._engaged_until = 0.0
    await process(harness, "someone else talking nearby", score=0.1)
    assert [role for role, _, _ in transcript()].count("overheard") == 2


@pytest.mark.asyncio
async def test_ambient_speech_is_shown_as_heard_when_the_listening_check_could_not_be_made(harness):
    session = harness.build(entry_mode="ambient")

    async def undecided(utterance, model, *, assistant_speaking, recent_exchange):
        return None

    harness.classifier.is_addressed = undecided
    await process(harness, "please open the quarterly report now", score=0.9)
    lines = [line for line in session._activity.snapshot(thinking=False, question=None)["transcript"] if line["role"] == "overheard"]
    assert [line["text"] for line in lines] == ["please open the quarterly report now"] and "did not finish" in lines[0]["note"]


def test_ambient_classification_budget_is_six_per_minute_and_slides(harness):
    session = harness.build()
    assert [session._ambient_budget_available() for _ in range(7)] == [True] * 6 + [False]
    harness.clock.advance(61)
    assert session._ambient_budget_available() is True


@pytest.mark.asyncio
async def test_cued_speech_strips_the_wake_phrase_and_runs_the_request(harness):
    harness.build()
    await process(harness, "Hey Basil, what's the weather today", cued=True)
    assert harness.classifier.calls == []
    assert {"type": "heard", "text": "what's the weather today"} in harness.websocket.sent_json
    assert harness.turns == ["what's the weather today"]
    assert log(harness) == [("orchestrator", "cued")]
    assert harness.session._engaged_until > harness.clock.now


@pytest.mark.asyncio
async def test_ambient_mode_cues_a_segment_the_detector_missed_from_its_spoken_wake_phrase(harness):
    session = harness.build(entry_mode="ambient")
    session._extend_engagement()
    await process(harness, "okay basil remind me where we were")
    assert harness.turns == ["remind me where we were"] and log(harness) == [("orchestrator", "cued")]


@pytest.mark.asyncio
async def test_unaddressed_speech_outside_the_engagement_window_is_only_checked_for_the_wake_phrase_on_this_mac_and_then_dropped(harness):
    harness.build()
    await process(harness, "should never be acted on")
    assert harness.recognizer.transcribe_local_only == [True] and harness.classifier.calls == [] and harness.turns == []
    assert log(harness) == [("no_wake_word", "gated")]
    assert harness.shadow.read()[0]["text"] is None


@pytest.mark.asyncio
async def test_a_request_that_starts_with_the_wake_phrase_is_answered_when_the_detector_missed_it(harness):
    harness.build()
    harness.recognizer.script.append("Hey Basil, what did I do yesterday?")
    await process(harness, "Hey Basil, what did I do yesterday?")
    assert harness.recognizer.transcribe_local_only == [True, False]
    assert harness.turns == ["what did I do yesterday?"] and log(harness) == [("orchestrator", "cued")]
    assert harness.session._engaged_until > harness.clock.now


@pytest.mark.asyncio
async def test_speech_that_merely_mentions_basil_is_not_rescued(harness):
    harness.build()
    await process(harness, "I told them Hey Basil is a good name for it")
    assert harness.turns == [] and log(harness) == [("no_wake_word", "gated")]


@pytest.mark.asyncio
async def test_the_wake_phrase_check_never_runs_for_a_rejected_voice_or_while_basil_is_speaking(harness):
    harness.build()
    await process(harness, "Hey Basil, what did I do yesterday?", score=0.1)
    assert harness.recognizer.transcribe_local_only == [] and log(harness) == [("speaker_rejected", "gated")]
    harness.session._output_route = "speaker"
    await process(harness, "Hey Basil, what did I do yesterday?", during_playback=True, score=0.4)
    assert harness.recognizer.transcribe_local_only == [] and log(harness)[-1] == ("not_barge_speaker", "gated")


@pytest.mark.asyncio
async def test_the_wake_phrase_check_without_a_local_model_just_drops_the_segment(harness):
    harness.build()
    harness.recognizer.script.append(RuntimeError("No transcription model is available"))
    await process(harness, "Hey Basil, what did I do yesterday?")
    assert harness.turns == [] and log(harness) == [("no_wake_word", "gated")]


@pytest.mark.asyncio
async def test_ambient_speech_inside_the_engagement_window_is_admitted_without_a_wake_word(harness):
    session = harness.build(entry_mode="ambient")
    session._extend_engagement()
    await process(harness, "and what about tomorrow")
    assert harness.turns == ["and what about tomorrow"] and log(harness) == [("orchestrator", "engaged")]


@pytest.mark.asyncio
async def test_wake_word_mode_needs_the_wake_phrase_for_every_request_even_inside_the_engagement_window(harness):
    session = harness.build()
    await process(harness, "Hey Basil, what's the weather today", cued=True)
    assert session._engaged_until > harness.clock.now
    harness.recognizer.script.append("and what about tomorrow")
    await process(harness, "and what about tomorrow")
    assert harness.turns == ["what's the weather today"]
    assert log(harness) == [("orchestrator", "cued"), ("no_wake_word", "gated")]


@pytest.mark.asyncio
async def test_wake_word_mode_lets_a_bare_wake_phrase_open_the_way_for_one_request_only(harness):
    harness.build()
    await process(harness, "Hey Basil", cued=True)
    await process(harness, "what is on my calendar")
    assert harness.turns == ["what is on my calendar"]
    assert log(harness) == [("wake_only", "cued"), ("orchestrator", "engaged")]
    await process(harness, "and the day after")
    assert harness.turns == ["what is on my calendar"] and log(harness)[-1] == ("no_wake_word", "gated")


@pytest.mark.asyncio
async def test_wake_word_mode_forgets_a_bare_wake_phrase_once_the_window_passes(harness):
    harness.build()
    await process(harness, "Hey Basil", cued=True)
    harness.clock.advance(harness.session._settings_store.load().engagement_window_seconds + 1)
    await process(harness, "what is on my calendar")
    assert harness.turns == [] and log(harness)[-1] == ("no_wake_word", "gated")


@pytest.mark.asyncio
async def test_wake_word_mode_takes_the_answer_to_a_question_basil_is_waiting_on_without_the_wake_phrase(harness):
    from api.services.voice_mode.orchestrator.ledger import ConfirmationLedger

    session = harness.build()
    session._orchestrator_ledger = ConfirmationLedger(harness.clock)
    session._orchestrator_ledger.ask("Stop the export?", ["t-1"])
    await process(harness, "yes go ahead")
    assert [mode for _action, mode in log(harness)] == ["engaged"]
    session._orchestrator_ledger.resolve(False)
    await process(harness, "and then what")
    assert log(harness)[-1] == ("no_wake_word", "gated")


@pytest.mark.asyncio
async def test_a_wake_word_alone_just_opens_the_engagement_window(harness):
    session = harness.build()
    await process(harness, "Hey Basil", cued=True)
    assert harness.classifier.calls == [] and log(harness) == [("wake_only", "cued")] and session._engaged_until > harness.clock.now


@pytest.mark.asyncio
async def test_its_own_speech_heard_back_is_ignored(harness):
    session = harness.build(entry_mode="ambient")
    session._memory.remember("Here is the quarterly summary you asked for earlier today")
    session._extend_engagement()
    await process(harness, "here is the quarterly summary you asked for")
    assert harness.classifier.calls == [] and log(harness) == [("own_speech", "engaged")]


@pytest.mark.asyncio
async def test_ambient_mode_needs_an_accepted_voiceprint_enough_words_and_budget(harness):
    harness.build(entry_mode="ambient")
    harness.gate.enrolled = True
    await process(harness, "what time is it", score=0.9)
    assert harness.classifier.calls[0].model is harness.models.local
    assert log(harness) == [("orchestrator", "ambient")]
    for text, score in (("okay then", 0.9), ("someone else talking nearby", 0.1), ("uncertain voice here now", 0.4)):
        harness.session._engaged_until = 0.0
        await process(harness, text, score=score)
    assert log(harness)[1:] == [("too_short", "ambient"), ("speaker_rejected", "gated"), ("no_wake_word", "gated")]
    for _ in range(6):
        harness.session._engaged_until = 0.0
        await process(harness, "tell me a story please", score=0.9)
    assert ("rate_limited", "ambient") in log(harness)


@pytest.mark.asyncio
async def test_ambient_speech_is_dropped_when_no_local_model_exists_and_while_paused(harness, monkeypatch):
    from api.services.voice_mode import session_actions

    session = harness.build(entry_mode="ambient")
    harness.gate.enrolled = True

    async def none(usage):
        return None

    monkeypatch.setattr(session_actions, "resolve_local_model", none)
    await process(harness, "please open the report", score=0.9)
    assert harness.classifier.calls == [] and log(harness) == [("no_local_model", "ambient")]
    session._ambient_paused_until = harness.clock.now + 600
    await process(harness, "please open the report", score=0.9)
    assert log(harness)[-1] == ("ambient_paused", "gated") and harness.turns == []


@pytest.mark.asyncio
async def test_ambient_speech_the_listening_check_does_not_accept_is_never_acted_on(harness):
    harness.build(entry_mode="ambient")
    harness.gate.enrolled = True
    harness.classifier.verdicts.extend([False, False])
    await process(harness, "that sounds good to me", score=0.9)
    await process(harness, "see you at lunch tomorrow", score=0.9)
    assert harness.turns == [] and not any(m.get("type") == "heard" for m in harness.websocket.sent_json)
    assert [entry[0] for entry in log(harness)] == ["not_addressed", "not_addressed"]
    assert [record["addressed"] for record in reversed(harness.shadow.read())] == [False, False]


@pytest.mark.asyncio
async def test_barge_in_while_basil_is_speaking_interrupts_it_and_a_stop_command_only_stops(harness):
    session = harness.build()
    session._output_route = "headphones"
    session._queue._speaking = True
    await process(harness, "stop", during_playback=True, cued=True)
    assert "stop_playback" in harness.websocket.types() and harness.classifier.calls == []
    assert log(harness) == [("stop_speaking", "cued")]
    harness.websocket.sent_json.clear()
    await process(harness, "actually tell me the weather", during_playback=True, score=0.9)
    assert "stop_playback" in harness.websocket.types() and harness.turns == ["actually tell me the weather"]
    assert log(harness)[-1] == ("orchestrator", "barge")


@pytest.mark.asyncio
async def test_voice_never_grants_an_approval_right_after_one_was_announced(harness):
    session = harness.build(entry_mode="ambient")
    session._extend_engagement()
    await session._on_broadcast_event({"event_type": "execution_approval_request", "approval_id": "a1"})
    await process(harness, "approve it")
    assert harness.turns == [] and support.APPROVAL_REFUSAL_TEXT in harness.queued_text()
    assert log(harness) == [("approval_refused", "engaged")]
    harness.clock.advance(session_module.APPROVAL_CONTEXT_SECONDS + 1)
    session._extend_engagement()
    await process(harness, "approve it")
    assert harness.turns == ["approve it"]


@pytest.mark.asyncio
async def test_transcription_problems_are_reported_or_skipped(harness):
    session = harness.build(entry_mode="ambient")
    session._extend_engagement()
    await process(harness, RuntimeError("model unloaded"))
    assert {"type": "error", "code": "asr_unavailable", "message": "No transcription model is available."} in harness.websocket.sent_json
    await process(harness, "   ")
    assert harness.turns == [] and log(harness) == []


@pytest.mark.asyncio
async def test_the_shadow_log_can_be_turned_off(harness):
    harness.build(shadow_mode=False)
    await process(harness, "Hey Basil what is up", cued=True)
    assert harness.shadow.read() == [] and harness.turns == ["what is up"]


@pytest.mark.asyncio
async def test_only_ambient_admission_is_restricted_to_a_local_transcription_model(harness):
    session = harness.build()
    await process(harness, "Hey Basil", cued=True)
    session._extend_engagement()
    await process(harness, "what is on my list")
    assert harness.recognizer.transcribe_local_only == [False, False]
    harness.build(entry_mode="ambient")
    harness.recognizer.transcribe_local_only.clear()
    harness.gate.enrolled = True
    await process(harness, "what time is it", score=0.9)
    assert harness.recognizer.transcribe_local_only == [True]


@pytest.mark.asyncio
async def test_a_failed_ambient_transcription_names_the_local_model_requirement(harness):
    harness.build(entry_mode="ambient")
    harness.gate.enrolled = True
    await process(harness, RuntimeError("model unloaded"), score=0.9)
    assert {"type": "error", "code": "asr_unavailable", "message": "No local transcription model is available."} in harness.websocket.sent_json
