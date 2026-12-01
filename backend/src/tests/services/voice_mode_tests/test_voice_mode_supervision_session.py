import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from langchain_core.messages import HumanMessage

from api.services.voice_mode.intent import VoiceContext
from api.services.voice_mode.orchestrator.context import build_turn_context
from api.services.voice_mode.orchestrator.tools import TurnState, _create_watch_tool
from api.services.voice_mode.settings_store import COMMITMENT_MAX_AGE_SECONDS, MAX_COMMITMENTS, VoiceStateStore
from api.services.voice_mode.speech_queue import PRIORITY_PROACTIVE
from api.services.voice_mode.supervision import DIGEST_QUIET_SECONDS, NEXT_PAUSE_QUIET_SECONDS

from .support import make_task
from .test_voice_mode_orchestrator_runtime import call
from .test_voice_mode_orchestrator_session import scripted  # noqa: F401
from .test_voice_mode_session_core import process


async def start_work(env, title_prompt="Summarize the standup notes into five bullets."):
    session = env.build(orchestrator_enabled=True)
    env.scripted.script = [call("start_agent_task", "c1", task_prompt=title_prompt), call("say", "c2", text="Started.")]
    await process(env, "Hey Basil, summarize the standup notes", cued=True)
    return session, env.submitted[0]["agent_task_id"]


def drain(session):
    """Play out what has been queued, as the speech worker would, so the session is quiet again."""
    heard = [item.text for item in session._queue._items]
    session._queue._items.clear()
    return heard


def finish(env, task_id, title="Standup", status="completed"):
    env.knowledge.tasks[task_id] = make_task(task_id, title=title, status=status)


@pytest.mark.asyncio
async def test_a_task_started_by_voice_is_promised_and_shown_to_the_model_and_the_panel(scripted):
    session, task_id = await start_work(scripted)
    assert task_id in scripted.state_store.load().commitments
    snapshot = await session.panel_snapshot()
    assert snapshot["watching"] and snapshot["watching"][0].startswith("Summarize the standup notes")
    scripted.scripted.script = [call("say", "c3", text="Still going.")]
    await process(scripted, "Hey Basil, how is it going", cued=True)
    shown = [message.content for message in scripted.scripted.seen[-1] if isinstance(message, HumanMessage)][-1]
    assert "Basil is already watching these and will tell the user when they finish" in shown and f"task id {task_id}" in shown


@pytest.mark.asyncio
async def test_the_promised_task_is_reported_at_the_next_pause_not_in_the_middle_of_the_conversation(scripted):
    session, task_id = await start_work(scripted)
    assert drain(session) == ["Started."]
    finish(scripted, task_id)
    await session._on_terminal(task_id, "completed")
    await session._deliver_supervision()
    assert scripted.queued_text() == []
    scripted.clock.advance(session._settings_store.load().engagement_window_seconds + NEXT_PAUSE_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["Standup is summarized."]
    assert session._queue._items[-1].priority == PRIORITY_PROACTIVE
    assert session._focus.active.task_id == task_id
    assert task_id not in scripted.state_store.load().commitments and (await session.panel_snapshot())["watching"] == []
    drain(session)
    await session._deliver_supervision()
    assert scripted.queued_text() == []


@pytest.mark.asyncio
async def test_a_task_nobody_asked_about_waits_for_a_long_quiet_and_is_not_summarized_by_the_model(scripted):
    session = scripted.build(orchestrator_enabled=True)
    session._last_user_speech = scripted.clock()
    finish(scripted, "t1", title="Report")
    await session._on_terminal("t1", "completed")
    assert scripted.recap.calls == []
    scripted.clock.advance(NEXT_PAUSE_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == []
    scripted.clock.advance(DIGEST_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["While you were busy, Report has finished."] and scripted.recap.calls == []


@pytest.mark.asyncio
async def test_several_unpromised_tasks_are_one_digest_sentence(scripted):
    session = scripted.build(orchestrator_enabled=True)
    for task_id, title, status in (("t1", "Report", "completed"), ("t2", "Budget", "completed"), ("t3", "Export", "failed")):
        finish(scripted, task_id, title, status)
        await session._on_terminal(task_id, status)
    scripted.clock.advance(NEXT_PAUSE_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["While you were busy, Report and Budget have finished and Export didn't complete."]


@pytest.mark.asyncio
async def test_each_task_is_reported_once_even_if_the_observer_repeats_itself(scripted):
    session = scripted.build(orchestrator_enabled=True)
    finish(scripted, "t1", "Report")
    await session._on_terminal("t1", "completed")
    await session._on_terminal("t1", "completed")
    scripted.clock.advance(DIGEST_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["While you were busy, Report has finished."]


@pytest.mark.asyncio
async def test_a_task_that_needs_input_is_announced_immediately_even_mid_conversation(scripted):
    session = scripted.build(orchestrator_enabled=True)
    session._engaged_until = scripted.clock() + 30
    scripted.knowledge.tasks["t1"] = make_task("t1", title="Report", status="awaiting_user_input")
    await session._on_attention("t1")
    await session._deliver_supervision()
    assert scripted.queued_text() == ["Report needs your input. Tell me what you'd like and I'll pass it along."]
    assert session._pending_attention == {"t1": "Report"}


@pytest.mark.asyncio
async def test_an_input_request_answered_on_screen_before_it_was_spoken_is_dropped(scripted):
    session = scripted.build(orchestrator_enabled=True)
    session._suspended = True
    scripted.knowledge.tasks["t1"] = make_task("t1", title="Report", status="awaiting_user_input")
    await session._on_attention("t1")
    await session._on_attention_cleared("t1")
    session._suspended = False
    await session._deliver_supervision()
    assert scripted.queued_text() == [] and session._pending_attention == {}


@pytest.mark.asyncio
async def test_nothing_is_said_during_a_meeting_and_finished_work_is_summed_up_afterwards(scripted):
    session, task_id = await start_work(scripted)
    assert drain(session) == ["Started."]
    session._suspended = True
    finish(scripted, task_id)
    await session._on_terminal(task_id, "completed")
    scripted.clock.advance(3600)
    await session._deliver_supervision()
    assert scripted.queued_text() == []
    session._suspended = False
    await session._deliver_supervision()
    session._last_user_speech = scripted.clock()
    scripted.clock.advance(DIGEST_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["While you were busy, Standup has finished."]


@pytest.mark.asyncio
async def test_with_announcements_off_an_unpromised_task_is_only_logged_but_a_promised_one_is_still_reported(scripted):
    session = scripted.build(orchestrator_enabled=True, speak_task_completions=False)
    finish(scripted, "t1", "Report")
    await session._on_terminal("t1", "completed")
    scripted.state_store.add_commitment("t2")
    finish(scripted, "t2", "Budget")
    await session._on_terminal("t2", "completed")
    scripted.clock.advance(DIGEST_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["Budget is summarized."]
    labels = [item["label"] for item in (await session.panel_snapshot())["actions"]]
    assert labels == ["Report finished", "Budget finished"]
    await session._on_attention("t3")
    assert session._pending_attention == {}


@pytest.mark.asyncio
async def test_a_failed_task_is_logged_as_failed_and_reported_plainly(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.state_store.add_commitment("t1")
    finish(scripted, "t1", "Report", "failed")
    await session._on_terminal("t1", "failed")
    scripted.clock.advance(NEXT_PAUSE_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["Report didn't complete."]
    action = (await session.panel_snapshot())["actions"][-1]
    assert action["label"] == "Report didn't complete" and action["status"] == "failed"


def finish_partial(env, task_id, title="Report"):
    task = make_task(task_id, title=title, status="failed")
    task.result_data = {"finalizer_result": {"success": False, "outcome": "partial", "outcome_reason": "The final response coverage is incomplete."}}
    env.knowledge.tasks[task_id] = task


@pytest.mark.asyncio
async def test_a_task_scored_partial_is_finished_with_a_partial_result_and_never_a_failure(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.state_store.add_commitment("t1")
    finish_partial(scripted, "t1")
    await session._on_terminal("t1", "failed")
    scripted.clock.advance(NEXT_PAUSE_QUIET_SECONDS)
    await session._deliver_supervision()
    assert "didn't complete" not in " ".join(scripted.queued_text())
    action = (await session.panel_snapshot())["actions"][-1]
    assert action["label"] == "Report finished with a partial result" and action["status"] == "done"


@pytest.mark.asyncio
async def test_a_task_that_finished_and_was_then_scored_partial_is_reported_once(scripted):
    session = scripted.build(orchestrator_enabled=True)
    finish(scripted, "t1", "Report")
    await session._on_terminal("t1", "completed")
    finish_partial(scripted, "t1")
    await session._on_terminal("t1", "failed")
    labels = [item["label"] for item in (await session.panel_snapshot())["actions"]]
    assert labels == ["Report finished"]


@pytest.mark.asyncio
async def test_a_partial_outcome_reaches_the_task_card_so_it_is_not_drawn_as_a_failure(scripted):
    session = scripted.build(orchestrator_enabled=True)
    session._activity._add_action("c1", "Started an agent", "done")
    session._activity._update_action(session._activity._actions[-1], "done", "t1")
    finish_partial(scripted, "t1")
    await session._on_task_status("t1", "failed")
    action = (await session.panel_snapshot())["actions"][-1]
    assert (action["task_status"], action["task_outcome"]) == ("failed", "partial")
    finish(scripted, "t2", "Other", "failed")
    session._activity._add_action("c2", "Started an agent", "done")
    session._activity._update_action(session._activity._actions[-1], "done", "t2")
    await session._on_task_status("t2", "failed")
    assert (await session.panel_snapshot())["actions"][-1]["task_outcome"] is None


@pytest.mark.asyncio
async def test_a_recap_that_fails_still_reports_the_task(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.state_store.add_commitment("t1")
    finish(scripted, "t1", "Report")

    async def broken(task, sections, model):
        raise RuntimeError("model down")

    session._services.recap_generator.generate = broken
    await session._on_terminal("t1", "completed")
    scripted.clock.advance(NEXT_PAUSE_QUIET_SECONDS)
    await session._deliver_supervision()
    assert scripted.queued_text() == ["Report has finished."]


@pytest.mark.asyncio
async def test_a_delivery_failure_does_not_stop_the_ticker_and_the_promise_stays(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.state_store.add_commitment("t1")
    finish(scripted, "t1", "Report")
    await session._on_terminal("t1", "completed")

    def broken(ids):
        raise OSError("disk full")

    session._state_store.clear_commitments = broken
    scripted.clock.advance(NEXT_PAUSE_QUIET_SECONDS)
    await session._deliver_supervision()
    assert "t1" in scripted.state_store.load().commitments


@pytest.mark.asyncio
async def test_a_promise_about_a_task_that_is_already_over_is_dropped_from_the_context(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.state_store.add_commitment("t1")
    scripted.state_store.add_commitment("t2")
    scripted.state_store.add_commitment("t9")
    finish(scripted, "t1", "Done already", "completed")
    scripted.knowledge.tasks["t2"] = make_task("t2", title="Still running", status="running")
    context = await session._build_context(engaged=True, assistant_speaking=False)
    assert context.commitments == [{"task_id": "t9", "title": "an earlier task"}, {"task_id": "t2", "title": "Still running"}]
    assert sorted(scripted.state_store.load().commitments) == ["t2", "t9"]


@pytest.mark.asyncio
async def test_a_finished_task_whose_report_is_still_waiting_keeps_its_promise(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.state_store.add_commitment("t1")
    finish(scripted, "t1", "Report")
    await session._on_terminal("t1", "completed")
    context = await session._build_context(engaged=True, assistant_speaking=False)
    assert [item["task_id"] for item in context.commitments] == ["t1"]


@pytest.mark.asyncio
async def test_watching_an_earlier_task_needs_a_known_unfinished_task(scripted):
    session = scripted.build(orchestrator_enabled=True)
    scripted.knowledge.tasks["t1"] = make_task("t1", title="Long job", status="running")
    scripted.knowledge.tasks["t2"] = make_task("t2", title="Old job", status="completed")
    assert await session._orchestrator_watch("t1") == "watching"
    assert await session._orchestrator_watch("t2") == "finished"
    assert await session._orchestrator_watch("ghost") == "unknown"
    assert list(scripted.state_store.load().commitments) == ["t1"] and (await session.panel_snapshot())["watching"] == ["Long job"]


@pytest.mark.asyncio
async def test_the_watch_tool_reports_each_outcome_honestly():
    outcomes = iter(["watching", "finished", "unknown"])

    async def watch(task_id):
        return next(outcomes)

    turn = TurnState()
    tool = _create_watch_tool(SimpleNamespace(watch_task=watch), turn)
    first, second, third = [json.loads(await tool.coroutine(task_id="t1")) for _ in range(3)]
    assert first["success"] is True and turn.actions == [{"kind": "watching_task", "task_id": "t1"}]
    assert second["success"] is False and "already finished" in second["error"]
    assert third["success"] is False and "not a task Basil knows" in third["error"]
    blank = json.loads(await tool.coroutine(task_id="  "))
    assert blank["success"] is False and len(turn.actions) == 1
    unavailable = json.loads(await _create_watch_tool(SimpleNamespace(watch_task=None), TurnState()).coroutine(task_id="t1"))
    assert unavailable["success"] is False


def test_the_turn_context_lists_what_is_being_watched_and_omits_the_line_when_nothing_is():
    base = {"engaged": True, "assistant_speaking": False, "focus": {}}
    now = datetime(2026, 11, 27, 9, 0).astimezone()
    with_watch = build_turn_context(VoiceContext(**base, commitments=[{"task_id": "t1", "title": "Report"}]), now)
    assert "will tell the user when they finish: Report (task id t1)." in with_watch
    assert "already watching" not in build_turn_context(VoiceContext(**base), now)


def test_commitments_survive_a_restart_and_old_or_excess_ones_are_pruned(voice_roots):
    store = VoiceStateStore()
    start = datetime(2026, 11, 1, tzinfo=timezone.utc)
    store.add_commitment("old", now=start)
    state = VoiceStateStore().add_commitment("fresh", now=start + timedelta(seconds=COMMITMENT_MAX_AGE_SECONDS + 1))
    assert list(state.commitments) == ["fresh"] and list(VoiceStateStore().load().commitments) == ["fresh"]
    for index in range(MAX_COMMITMENTS + 5):
        store.add_commitment(f"t{index}", now=start + timedelta(seconds=COMMITMENT_MAX_AGE_SECONDS + 10 + index))
    kept = store.load().commitments
    assert len(kept) == MAX_COMMITMENTS and f"t{MAX_COMMITMENTS + 4}" in kept and "t0" not in kept
    store.clear_commitments(["t24", "missing"])
    assert "t24" not in store.load().commitments


def test_a_commitment_with_an_unreadable_timestamp_is_discarded_instead_of_breaking_the_file(voice_roots):
    from api.services.voice_mode import paths

    store = VoiceStateStore()
    store.add_commitment("good")
    raw = json.loads(paths.state_path().read_text(encoding="utf-8"))
    raw["commitments"]["bad"] = "not a date"
    paths.state_path().write_text(json.dumps(raw), encoding="utf-8")
    state = store.add_commitment("next")
    assert sorted(state.commitments) == ["good", "next"]
