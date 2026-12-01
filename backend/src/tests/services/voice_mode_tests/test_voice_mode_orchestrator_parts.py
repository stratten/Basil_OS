import json
from datetime import datetime
from types import SimpleNamespace

import pytest

from api.services.voice_mode.intent import VoiceContext
from api.services.voice_mode.orchestrator import tools as orchestrator_tools
from api.services.voice_mode.orchestrator.context import build_turn_context
from api.services.voice_mode.orchestrator.ledger import ASK_TTL_SECONDS, GRANT_TTL_SECONDS, ConfirmationLedger
from api.services.voice_mode.orchestrator.tools import ToolHooks, TurnState
from api.services.voice_mode.orchestrator.verbs import spoken_verb
from api.services.voice_mode.task_directory import TaskSummary

from .support import FakeClock


def make_ledger():
    clock = FakeClock()
    return ConfirmationLedger(clock), clock


def test_nothing_is_authorized_before_the_user_says_yes():
    ledger, _clock = make_ledger()
    ledger.ask("Stop the export?", ["t-1"])
    assert ledger.authorizes(["t-1"]) is False


def test_a_yes_authorizes_exactly_the_tasks_that_were_asked_about():
    ledger, _clock = make_ledger()
    ledger.ask("Stop the export?", ["t-1", "t-2"])
    ledger.resolve(True)
    assert ledger.authorizes(["t-1"]) is True
    assert ledger.authorizes(["t-1", "t-2"]) is True
    assert ledger.authorizes(["t-1", "t-3"]) is False
    assert ledger.authorizes([]) is False
    assert ledger.authorizes([""]) is False


def test_a_no_grants_nothing_and_clears_the_question():
    ledger, _clock = make_ledger()
    ledger.ask("Stop the export?", ["t-1"])
    ledger.resolve(False)
    assert ledger.pending is None
    assert ledger.authorizes(["t-1"]) is False


def test_a_grant_is_spent_once_per_task():
    ledger, _clock = make_ledger()
    ledger.ask("Stop it?", ["t-1"])
    ledger.resolve(True)
    ledger.spend(["t-1"])
    assert ledger.authorizes(["t-1"]) is False


def test_an_unanswered_question_expires_and_cannot_be_granted():
    ledger, clock = make_ledger()
    ledger.ask("Stop it?", ["t-1"])
    clock.advance(ASK_TTL_SECONDS + 1)
    assert ledger.pending is None
    assert ledger.resolve(True) is None
    assert ledger.authorizes(["t-1"]) is False


def test_a_grant_expires():
    ledger, clock = make_ledger()
    ledger.ask("Stop it?", ["t-1"])
    ledger.resolve(True)
    clock.advance(GRANT_TTL_SECONDS + 1)
    assert ledger.authorizes(["t-1"]) is False


def test_a_new_question_replaces_the_unanswered_one_and_never_inherits_its_tasks():
    ledger, _clock = make_ledger()
    ledger.ask("Stop the export?", ["t-1"])
    ledger.ask("Stop the report?", ["t-2"])
    ledger.resolve(True)
    assert ledger.authorizes(["t-2"]) is True
    assert ledger.authorizes(["t-1"]) is False


@pytest.mark.parametrize(
    "text,action",
    [
        ("stop", "stop_speaking"),
        ("Hey Basil, be quiet", "stop_speaking"),
        ("pause listening", "pause_listening"),
        ("Okay, end voice mode please", "end_session"),
        ("goodbye Basil", "end_session"),
        ("never mind", "park_focus"),
        ("Forget it.", "park_focus"),
    ],
)
def test_verb_phrases_are_decided_without_a_model(text, action):
    assert spoken_verb(text) == action


@pytest.mark.parametrize("text", ["", "what's the weather", "stop the export task", "thanks that's all for now", "cancel my meeting with Sam"])
def test_anything_else_is_left_to_the_orchestrator(text):
    assert spoken_verb(text) is None


def test_turn_context_names_the_clock_focus_waiting_tasks_and_recent_tasks():
    context = VoiceContext(
        engaged=True,
        assistant_speaking=True,
        focus={"active": {"kind": "task", "title": "Quarterly report", "task_id": "t-9"}, "parked": [{"kind": "topic", "title": "Desk research", "task_id": None}]},
        recent_tasks=[TaskSummary("t-9", "Quarterly report", "completed", "write the report", "other")],
        pending_attention=[{"task_id": "t-4", "title": "Invoice export"}],
        recent_exchange=[{"role": "user", "text": "hello"}],
    )
    text = build_turn_context(context, datetime(2026, 11, 27, 9, 5))
    assert "Friday November 27, 2026, 9:05 AM" in text
    assert "Quarterly report (task id t-9)" in text
    assert "Set aside earlier: Desk research." in text
    assert "Invoice export (task id t-4)" in text
    assert "- Quarterly report [completed] (task id t-9) - asked: write the report" in text
    assert "The user interrupted while you were speaking." in text
    assert "- user: hello" in text


def test_turn_context_with_nothing_going_on_says_so():
    text = build_turn_context(VoiceContext(engaged=True, assistant_speaking=False, focus={"active": None, "parked": []}), datetime(2026, 11, 27, 14, 30))
    assert "currently about: nothing." in text and "There are no recent tasks." in text and "2:30 PM" in text


class Recorder:
    def __init__(self, clock):
        self.spoken = []
        self.started = []
        self.answers = []
        self.waiting = set()
        self.answer_ok = True
        self.ledger = ConfirmationLedger(clock)
        self.submit_calls = []
        self.submit_result = {"success": True}
        self.submit_error = None
        self.no_submitter = False
        self.known_tasks = {"t-1", "t-2"}
        self.shown = []
        self.show_outcome = {"ok": True}

    def hooks(self):
        async def on_started(task_id, prompt):
            self.started.append((task_id, prompt))

        async def answer(task_id, text):
            self.answers.append((task_id, text))
            return self.answer_ok

        async def show(verb, params):
            self.shown.append((verb, params))
            return self.show_outcome

        async def task_exists(task_id):
            return task_id in self.known_tasks

        return ToolHooks(
            speak=self.spoken.append,
            ledger=self.ledger,
            submission_service=lambda: SimpleNamespace(),
            on_task_started=on_started,
            waiting_task_ids=lambda: self.waiting,
            answer_task=answer,
            show=show,
            task_exists=task_exists,
        )

    def submitter(self):
        recorder = self

        class Submitter:
            async def process_agent_task_direct(self, **kwargs):
                recorder.submit_calls.append(kwargs)
                if recorder.submit_error is not None:
                    raise recorder.submit_error
                return recorder.submit_result

        return None if self.no_submitter else Submitter()


@pytest.fixture
def recorder(monkeypatch):
    from api.services.agent_processing.tools.internal_basil_tools import separate_agent_task_tool

    recorded = Recorder(FakeClock())
    monkeypatch.setattr(separate_agent_task_tool, "_direct_submitter", lambda service: recorded.submitter())
    return recorded


def tool_named(recorder, turn, name):
    return next(tool for tool in orchestrator_tools.create_orchestrator_tools(recorder.hooks(), turn) if tool.name == name)


@pytest.mark.asyncio
async def test_the_tool_set_has_the_voice_tools_and_no_delete_or_approve(recorder):
    names = [tool.name for tool in orchestrator_tools.create_orchestrator_tools(recorder.hooks(), TurnState())]
    assert names[:2] == ["start_agent_task", "find_agent_tasks"]
    assert {"manage_agent_tasks", "reply_to_task", "show", "look_back", "ask_to_confirm", "say"} <= set(names)
    assert "query_unified_history" not in names
    assert not any("approve" in name or "approval" in name for name in names)
    manage = next(tool for tool in orchestrator_tools.create_orchestrator_tools(recorder.hooks(), TurnState()) if tool.name == "manage_agent_tasks")
    assert set(manage.args_schema.model_json_schema()["properties"]["action"]["enum"]) == {"stop", "archive", "unarchive"}


@pytest.mark.asyncio
async def test_say_speaks_once_refuses_repeats_and_caps_the_turn(recorder):
    turn = TurnState()
    say = tool_named(recorder, turn, "say")
    assert json.loads(await say.ainvoke({"text": "Got it."}))["spoken"] is True
    assert json.loads(await say.ainvoke({"text": "got it"}))["spoken"] is False
    for number in range(2, 5):
        assert json.loads(await say.ainvoke({"text": f"Line {number}."}))["spoken"] is True
    assert json.loads(await say.ainvoke({"text": "One more."}))["spoken"] is False
    assert recorder.spoken == ["Got it.", "Line 2.", "Line 3.", "Line 4."]


@pytest.mark.asyncio
async def test_starting_a_task_submits_the_prompt_shows_the_users_words_and_reports_it_as_not_finished(recorder):
    turn = TurnState(utterance="write up the standup notes")
    start = tool_named(recorder, turn, "start_agent_task")
    result = json.loads(await start.ainvoke({"task_prompt": "Summarize today's standup notes into five bullets."}))
    assert result["success"] is True and "do not describe any result" in result["note"]
    call = recorder.submit_calls[0]
    assert call["agent_task"] == "Summarize today's standup notes into five bullets."
    assert call["display_prompt_markdown"] == "write up the standup notes"
    assert call["agent_task_id"] == result["agent_task_id"] and "origin_type" not in call
    assert turn.started_task_ids == [result["agent_task_id"]]
    assert recorder.started == [(result["agent_task_id"], "Summarize today's standup notes into five bullets.")]


@pytest.mark.asyncio
async def test_the_same_prompt_in_one_turn_starts_one_task(recorder):
    turn = TurnState()
    start = tool_named(recorder, turn, "start_agent_task")
    first = json.loads(await start.ainvoke({"task_prompt": "Research standing desks."}))
    second = json.loads(await start.ainvoke({"task_prompt": "Research standing desks."}))
    assert second["already_started"] is True and second["agent_task_id"] == first["agent_task_id"]
    assert len(recorder.submit_calls) == 1


@pytest.mark.asyncio
async def test_a_task_that_cannot_be_started_is_reported_honestly(recorder):
    start = tool_named(recorder, TurnState(), "start_agent_task")
    recorder.no_submitter = True
    assert json.loads(await start.ainvoke({"task_prompt": "Do it."}))["success"] is False
    recorder.no_submitter = False
    recorder.submit_error = RuntimeError("queue is full")
    assert json.loads(await start.ainvoke({"task_prompt": "Do it."})) == {"success": False, "error": "queue is full"}
    recorder.submit_error = None
    recorder.submit_result = {"success": False, "error": "not accepted"}
    assert json.loads(await start.ainvoke({"task_prompt": "Do it again."}))["error"] == "not accepted"
    assert recorder.started == []


@pytest.mark.asyncio
async def test_asking_to_confirm_speaks_the_question_records_it_and_ends_the_turn(recorder):
    turn = TurnState()
    ask = tool_named(recorder, turn, "ask_to_confirm")
    await ask.ainvoke({"question": "Stop the export?", "task_ids": ["t-1"]})
    assert recorder.spoken == ["Stop the export?"] and turn.awaiting_confirmation is True
    assert recorder.ledger.pending.task_ids == frozenset({"t-1"})


@pytest.mark.asyncio
async def test_stopping_a_task_is_refused_until_the_user_has_said_yes_to_that_task(recorder, monkeypatch):
    calls = []

    async def original(**kwargs):
        calls.append(kwargs)
        return json.dumps({"success": True, "outcomes": [{"task_id": kwargs["task_ids"][0], "outcome": "done"}]})

    turn = TurnState()
    manage = orchestrator_tools._create_manage_tool(recorder.hooks(), turn, SimpleNamespace(coroutine=original))
    refused = json.loads(await manage.ainvoke({"action": "stop", "task_ids": ["t-1"]}))
    assert refused["refused"] is True and calls == []
    recorder.ledger.ask("Stop the export?", ["t-1"])
    assert json.loads(await manage.ainvoke({"action": "stop", "task_ids": ["t-1"]}))["refused"] is True
    recorder.ledger.resolve(True)
    assert json.loads(await manage.ainvoke({"action": "stop", "task_ids": ["t-2"]}))["refused"] is True
    assert json.loads(await manage.ainvoke({"action": "stop", "task_ids": ["t-1"]}))["success"] is True
    assert [call["task_ids"] for call in calls] == [["t-1"]]
    assert json.loads(await manage.ainvoke({"action": "stop", "task_ids": ["t-1"]}))["refused"] is True


@pytest.mark.asyncio
async def test_archiving_needs_no_confirmation_and_delete_cannot_be_requested(recorder):
    calls = []

    async def original(**kwargs):
        calls.append(kwargs)
        return json.dumps({"success": True})

    manage = orchestrator_tools._create_manage_tool(recorder.hooks(), TurnState(), SimpleNamespace(coroutine=original))
    assert json.loads(await manage.ainvoke({"action": "archive", "task_ids": ["t-1"]}))["success"] is True
    with pytest.raises(Exception):
        await manage.ainvoke({"action": "delete", "task_ids": ["t-1"]})
    assert [call["action"] for call in calls] == ["archive"]


@pytest.mark.asyncio
async def test_replying_to_a_task_works_only_for_a_task_that_is_waiting(recorder):
    turn = TurnState()
    reply = tool_named(recorder, turn, "reply_to_task")
    assert json.loads(await reply.ainvoke({"task_id": "t-4", "answer": "Use the blue one."}))["success"] is False
    assert recorder.answers == []
    recorder.waiting = {"t-4"}
    assert json.loads(await reply.ainvoke({"task_id": "t-4", "answer": "Use the blue one."}))["success"] is True
    assert recorder.answers == [("t-4", "Use the blue one.")]
    recorder.answer_ok = False
    assert json.loads(await reply.ainvoke({"task_id": "t-4", "answer": "Again."}))["success"] is False


@pytest.mark.parametrize(
    "raw,expected",
    [
        ('["t-1"]', ["t-1"]),
        ('["t-1", "t-2"]', ["t-1", "t-2"]),
        ("t-1, t-2", ["t-1", "t-2"]),
        ("t-1", ["t-1"]),
        (["t-1"], ["t-1"]),
    ],
)
@pytest.mark.asyncio
async def test_a_task_id_list_sent_as_a_string_is_accepted_the_way_local_models_send_it(recorder, raw, expected):
    seen = []

    async def original(**kwargs):
        seen.append(kwargs["task_ids"])
        return json.dumps({"success": True})

    manage = orchestrator_tools._create_manage_tool(recorder.hooks(), TurnState(), SimpleNamespace(coroutine=original))
    await manage.ainvoke({"action": "archive", "task_ids": raw})
    assert seen == [expected]


@pytest.mark.asyncio
async def test_a_confirmation_question_with_its_ids_sent_as_a_string_is_recorded_with_those_ids(recorder):
    ask = tool_named(recorder, TurnState(), "ask_to_confirm")
    await ask.ainvoke({"question": "Stop the export?", "task_ids": '["t-export"]'})
    assert recorder.ledger.pending.task_ids == frozenset({"t-export"})


@pytest.mark.asyncio
async def test_an_empty_or_unparseable_id_string_is_not_accepted_for_managing_tasks(recorder):
    manage = orchestrator_tools._create_manage_tool(recorder.hooks(), TurnState(), SimpleNamespace(coroutine=None))
    for raw in ("", "[not json"):
        with pytest.raises(Exception):
            await manage.ainvoke({"action": "archive", "task_ids": raw})


@pytest.mark.asyncio
async def test_asking_twice_in_one_turn_speaks_once_and_keeps_the_first_question(recorder):
    turn = TurnState()
    ask = tool_named(recorder, turn, "ask_to_confirm")
    await ask.ainvoke({"question": "Stop the export?", "task_ids": ["t-1"]})
    second = json.loads(await ask.ainvoke({"question": "Really stop the export?", "task_ids": ["t-2"]}))
    assert second["asked"] is False and recorder.spoken == ["Stop the export?"]
    assert recorder.ledger.pending.task_ids == frozenset({"t-1"})


@pytest.mark.asyncio
async def test_the_real_history_tool_accepts_a_list_argument_sent_as_a_json_string(recorder):
    tools = {tool.name: tool for tool in orchestrator_tools.create_orchestrator_tools(recorder.hooks(), TurnState())}
    schema = tools["look_back"].args_schema
    parsed = schema.model_validate({"source_kinds": '["agent_task", "meeting"]', "query": "pricing"})
    assert parsed.source_kinds == ["agent_task", "meeting"] and parsed.query == "pricing"


def test_a_text_argument_that_merely_starts_with_a_bracket_is_left_alone(recorder):
    tools = {tool.name: tool for tool in orchestrator_tools.create_orchestrator_tools(recorder.hooks(), TurnState())}
    parsed = tools["find_agent_tasks"].args_schema.model_validate({"text": "[draft] report"})
    assert parsed.text == "[draft] report"


@pytest.mark.asyncio
async def test_showing_a_known_task_asks_the_app_to_open_it_and_records_the_action(recorder):
    turn = TurnState()
    show = tool_named(recorder, turn, "show")
    result = json.loads(await show.ainvoke({"surface": "task", "task_id": "t-1"}))
    assert result["success"] is True and recorder.shown == [("open_task", {"task_id": "t-1"})]
    assert turn.actions == [{"kind": "showed", "surface": "task"}]


@pytest.mark.asyncio
async def test_showing_a_task_that_does_not_exist_or_has_no_id_never_reaches_the_app(recorder):
    show = tool_named(recorder, TurnState(), "show")
    unknown = json.loads(await show.ainvoke({"surface": "task", "task_id": "made-up"}))
    missing = json.loads(await show.ainvoke({"surface": "task"}))
    assert unknown["success"] is False and missing["success"] is False and recorder.shown == []


@pytest.mark.asyncio
async def test_showing_settings_opens_the_window_on_a_tab_or_without_one(recorder):
    show = tool_named(recorder, TurnState(), "show")
    await show.ainvoke({"surface": "settings", "tab": "models"})
    await show.ainvoke({"surface": "settings"})
    assert recorder.shown == [("open_settings", {"tab": "models"}), ("open_settings", {})]


@pytest.mark.asyncio
async def test_a_refusal_from_the_app_is_reported_as_a_failure_and_not_recorded_as_shown(recorder):
    recorder.show_outcome = {"ok": False, "error": "The Basil app is not connected, so it could not be asked to do that."}
    turn = TurnState()
    result = json.loads(await tool_named(recorder, turn, "show").ainvoke({"surface": "task", "task_id": "t-1"}))
    assert result["success"] is False and "not connected" in result["error"] and turn.actions == []


@pytest.mark.asyncio
async def test_an_unknown_surface_is_refused_by_the_schema(recorder):
    with pytest.raises(Exception):
        await tool_named(recorder, TurnState(), "show").ainvoke({"surface": "terminal"})


@pytest.mark.asyncio
async def test_without_a_task_lookup_a_task_cannot_be_shown(recorder):
    hooks = recorder.hooks()
    hooks.task_exists = None
    show = next(tool for tool in orchestrator_tools.create_orchestrator_tools(hooks, TurnState()) if tool.name == "show")
    assert json.loads(await show.ainvoke({"surface": "task", "task_id": "t-1"}))["success"] is False
