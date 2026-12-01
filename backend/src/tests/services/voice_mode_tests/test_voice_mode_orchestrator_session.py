from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from api.services.voice_mode import session_actions, session_orchestrator
from api.services.voice_mode.session_support import GENERIC_ERROR_TEXT

from .test_voice_mode_orchestrator_runtime import ScriptedChatModel, call
from .test_voice_mode_session_core import log, process


@pytest.fixture
def scripted(harness, monkeypatch):
    from api.core.models.reasoning import model_runtime_profile
    from api.services.agent_processing.lifecycle.execution_graph import agent_executor_factory
    from api.services.agent_processing.tools.internal_basil_tools import separate_agent_task_tool

    model = ScriptedChatModel()
    submitted = []

    class Submitter:
        async def process_agent_task_direct(self, **kwargs):
            submitted.append(kwargs)
            return {"success": True}

    monkeypatch.setattr(agent_executor_factory, "create_langchain_llm_from_model", lambda loaded: model)
    monkeypatch.setattr(model_runtime_profile, "resolve_runtime_model_profile", lambda loaded: None)
    monkeypatch.setattr(separate_agent_task_tool, "_direct_submitter", lambda service: Submitter())
    harness.scripted = model
    harness.submitted = submitted
    return harness


@pytest.mark.asyncio
async def test_a_cued_request_goes_straight_to_the_orchestrator_without_the_listening_check(scripted):
    scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("say", "c1", text="Three thousand.")]
    await process(scripted, "Hey Basil, what's two hundred times fifteen", cued=True)
    assert scripted.classifier.calls == []
    assert {"type": "heard", "text": "what's two hundred times fifteen"} in scripted.websocket.sent_json
    assert scripted.queued_text() == ["Three thousand."]
    assert log(scripted) == [("orchestrator", "cued")]
    shown = [message.content for message in scripted.scripted.seen[0] if isinstance(message, HumanMessage)][0]
    assert "The user said: \"what's two hundred times fifteen\"" in shown and "Local time:" in shown


@pytest.mark.asyncio
async def test_a_verb_phrase_runs_instantly_without_the_model(scripted):
    session = scripted.build(orchestrator_enabled=True)
    await process(scripted, "Hey Basil, pause listening", cued=True)
    assert scripted.scripted.seen == [] and scripted.classifier.calls == []
    assert session._ambient_paused_until > scripted.clock()
    assert any("stay quiet" in text for text in scripted.queued_text())


@pytest.mark.asyncio
async def test_starting_work_by_voice_focuses_the_task_and_leaves_its_completion_to_the_observer(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [
        call("start_agent_task", "c1", task_prompt="Summarize the standup notes into five bullets."),
        call("say", "c2", text="I've started on the standup summary."),
    ]
    await process(scripted, "Hey Basil, summarize the standup notes", cued=True)
    task_id = scripted.submitted[0]["agent_task_id"]
    assert session._focus.active.task_id == task_id and session._focus.active.title.startswith("Summarize the standup notes")
    assert session._directory.is_voice_task(task_id) is False
    assert scripted.queued_text() == ["I've started on the standup summary."]


@pytest.mark.asyncio
async def test_a_spoken_yes_to_the_orchestrators_question_lets_it_act(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("ask_to_confirm", "c1", question="Stop the export?", task_ids=["t-1"])]
    await process(scripted, "Hey Basil, cancel the export", cued=True)
    assert scripted.queued_text() == ["Stop the export?"] and session._orchestrator_ledger.authorizes(["t-1"]) is False
    scripted.scripted.script = [call("say", "c2", text="Okay, I've stopped it.")]
    await process(scripted, "yes", cued=True)
    assert session._orchestrator_ledger.authorizes(["t-1"]) is True
    shown = [message.content for message in scripted.scripted.seen[-1] if isinstance(message, HumanMessage)][-1]
    assert "answered yes to your question: Stop the export?" in shown
    assert scripted.queued_text()[-1] == "Okay, I've stopped it."
    assert scripted.classifier.calls == []


@pytest.mark.asyncio
async def test_a_spoken_no_grants_nothing_and_is_remembered(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("ask_to_confirm", "c1", question="Stop the export?", task_ids=["t-1"])]
    await process(scripted, "Hey Basil, cancel the export", cued=True)
    await process(scripted, "no", cued=True)
    assert session._orchestrator_ledger.authorizes(["t-1"]) is False and session._orchestrator_ledger.pending is None
    assert scripted.queued_text()[-1] == "Okay."
    assert any("answered no to your question: Stop the export?" in str(message.content) for message in session._orchestrator._history)


@pytest.mark.asyncio
async def test_an_unrelated_reply_drops_the_question_and_is_handled_as_a_new_request(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("ask_to_confirm", "c1", question="Stop the export?", task_ids=["t-1"])]
    await process(scripted, "Hey Basil, cancel the export", cued=True)
    scripted.scripted.script = [call("say", "c2", text="It's nine o'clock.")]
    await process(scripted, "what time is it", cued=True)
    assert session._orchestrator_ledger.pending is None and session._orchestrator_ledger.authorizes(["t-1"]) is False
    assert scripted.queued_text()[-1] == "It's nine o'clock."
    assert any("did not answer your question" in str(message.content) for message in session._orchestrator._history)


@pytest.mark.asyncio
async def test_a_yes_with_nothing_pending_is_just_a_request(scripted):
    scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("say", "c1", text="Yes to what?")]
    await process(scripted, "Hey Basil, yes", cued=True)
    assert scripted.queued_text() == ["Yes to what?"]


@pytest.mark.asyncio
async def test_a_model_failure_apologizes_and_the_session_carries_on(scripted):
    scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [RuntimeError("model crashed"), call("say", "c2", text="Back again.")]
    await process(scripted, "Hey Basil, hello", cued=True)
    assert scripted.queued_text() == [GENERIC_ERROR_TEXT]
    await process(scripted, "Hey Basil, hello again", cued=True)
    assert scripted.queued_text()[-1] == "Back again."


@pytest.mark.asyncio
async def test_a_stuck_orchestrator_is_abandoned_with_an_apology(scripted, monkeypatch):
    import asyncio

    monkeypatch.setattr(session_orchestrator, "ORCHESTRATOR_TURN_SECONDS", 0.2)
    scripted.build(orchestrator_enabled=True)
    session = scripted.session

    async def hang(utterance, context_text, model):
        await asyncio.sleep(60)

    session._orchestrator_instance().run_turn = hang
    await asyncio.wait_for(process(scripted, "Hey Basil, hello", cued=True), timeout=5.0)
    assert scripted.queued_text() == [GENERIC_ERROR_TEXT]


@pytest.mark.asyncio
async def test_without_any_model_the_failure_is_shown_and_spoken_and_nothing_else_handles_it(scripted, monkeypatch):
    async def none(usage):
        return None

    monkeypatch.setattr(session_actions, "resolve_local_model", none)
    monkeypatch.setattr(session_actions, "resolve_configured_model", none)
    session = scripted.build()
    await process(scripted, "Hey Basil, what's the weather", cued=True)
    assert scripted.scripted.seen == [] and scripted.queued_text() == [session_orchestrator.NO_MODEL_TEXT]
    assert [(line["label"], line["status"]) for line in (await session.panel_snapshot())["actions"]] == [(session_orchestrator.NO_MODEL_LABEL, "failed")]


@pytest.mark.asyncio
async def test_an_ambient_request_passes_the_listening_check_and_goes_to_the_orchestrator_unchanged(scripted):
    scripted.build(entry_mode="ambient")
    scripted.classifier.verdicts = [True]
    scripted.scripted.script = [call("say", "c1", text="Drafting it.")]
    await process(scripted, "draft a note to the landlord about the heating", score=0.9)
    assert len(scripted.classifier.calls) == 1 and scripted.classifier.calls[0].assistant_speaking is False
    shown = [message.content for message in scripted.scripted.seen[0] if isinstance(message, HumanMessage)][0]
    assert 'The user said: "draft a note to the landlord about the heating"' in shown
    assert scripted.queued_text() == ["Drafting it."]
    assert log(scripted) == [("orchestrator", "ambient")]


@pytest.mark.asyncio
async def test_an_ambient_verb_is_run_instantly_after_the_listening_check(scripted):
    session = scripted.build(entry_mode="ambient")
    scripted.classifier.verdicts = [True]
    await process(scripted, "go quiet for a while", score=0.9)
    assert scripted.scripted.seen == [] and session._ambient_paused_until > scripted.clock()


@pytest.mark.asyncio
async def test_unaddressed_ambient_speech_never_reaches_the_orchestrator(scripted):
    scripted.build(entry_mode="ambient")
    scripted.classifier.verdicts = [False]
    await process(scripted, "I wonder what we should have for dinner tonight", score=0.9)
    assert scripted.scripted.seen == [] and scripted.queued_text() == []
    assert log(scripted) == [("not_addressed", "ambient")]


@pytest.mark.asyncio
async def test_ambient_speech_without_a_local_model_is_logged_and_ignored(scripted, monkeypatch):
    async def none(usage):
        return None

    monkeypatch.setattr(session_actions, "resolve_local_model", none)
    scripted.build(entry_mode="ambient")
    await process(scripted, "draft a note to the landlord about the heating", score=0.9)
    assert scripted.scripted.seen == [] and scripted.queued_text() == []
    assert log(scripted) == [("no_local_model", "ambient")]


@pytest.mark.asyncio
async def test_a_waiting_task_can_be_answered_by_voice(scripted):
    session = scripted.build(orchestrator_enabled=True)
    session._pending_attention["t-4"] = "Invoice export"
    scripted.scripted.script = [call("reply_to_task", "c1", task_id="t-4", answer="Use the blue template."), call("say", "c2", text="Passed that along.")]
    await process(scripted, "Hey Basil, tell it to use the blue template", cued=True)
    assert scripted.submission.clarifications == [("t-4", "Use the blue template.")]
    assert "t-4" not in session._pending_attention and scripted.queued_text() == ["Passed that along."]


def test_settings_stored_by_earlier_versions_still_load_without_the_removed_keys(harness, voice_roots):
    import json

    voice_roots["data"].mkdir(parents=True, exist_ok=True)
    (voice_roots["data"] / "settings.json").write_text(json.dumps({"orchestrator_enabled": True, "understanding_model": "x", "orchestrator_selected_model": False, "voice": "af_heart"}))
    loaded = harness.settings.load()
    assert loaded.voice == "af_heart" and not hasattr(loaded, "orchestrator_enabled") and not hasattr(loaded, "understanding_model")


@pytest.mark.asyncio
async def test_a_turn_that_starts_work_without_speaking_still_tells_the_user(scripted):
    scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("start_agent_task", "c1", task_prompt="Research standing desks."), AIMessage(content="")]
    await process(scripted, "Hey Basil, research standing desks", cued=True)
    assert scripted.queued_text() == [session_orchestrator.STARTED_TEXT]


@pytest.mark.asyncio
async def test_a_turn_that_achieves_nothing_and_says_nothing_asks_the_user_to_rephrase(scripted):
    scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [AIMessage(content="<think>hmm</think>")]
    await process(scripted, "Hey Basil, mumble mumble", cued=True)
    assert scripted.queued_text() == [session_orchestrator.NO_RESULT_TEXT]
