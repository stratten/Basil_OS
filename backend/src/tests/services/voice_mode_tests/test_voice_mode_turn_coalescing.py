"""A question said in pieces is answered as one request, and a request that already did something is never redone."""

import asyncio

import pytest

from api.services.voice_mode.orchestrator.tools import TurnState

from .test_voice_mode_session_core import log, process


def started_calls():
    return {"started": [], "finished": []}


async def wire(harness, record, hold=True):
    session = harness.build()
    release = asyncio.Event()

    async def run(text, model, note=""):
        record["started"].append(text)
        if hold:
            await release.wait()
        record["finished"].append(text)

    async def model():
        return object()

    session._run_orchestrator = run
    session._orchestrator_model = model
    return session, release


async def let_run():
    for _ in range(5):
        await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_a_second_piece_said_while_the_first_is_still_being_worked_on_becomes_one_request(harness):
    record = started_calls()
    session, release = await wire(harness, record)
    await session._handle_addressed("what did I do yesterday and")
    await let_run()
    await session._handle_addressed("what was decided about pricing")
    await let_run()
    release.set()
    await harness.settle()
    assert record["started"] == ["what did I do yesterday and", "what did I do yesterday and what was decided about pricing"]
    assert record["finished"] == ["what did I do yesterday and what was decided about pricing"]


@pytest.mark.asyncio
async def test_three_pieces_merge_into_one_request(harness):
    record = started_calls()
    session, release = await wire(harness, record)
    for piece in ("first part", "second part", "third part"):
        await session._handle_addressed(piece)
        await let_run()
    release.set()
    await harness.settle()
    assert record["finished"] == ["first part second part third part"]


@pytest.mark.asyncio
async def test_a_request_that_already_spoke_is_final_and_the_next_piece_is_a_separate_follow_up(harness):
    record = started_calls()
    session, release = await wire(harness, record)
    await session._handle_addressed("what is on my list")
    await let_run()
    session._orchestrator_instance().current_turn = TurnState(utterance="what is on my list", said=["Two things."])
    await session._handle_addressed("and open the first one")
    await let_run()
    release.set()
    await harness.settle()
    assert record["started"] == ["what is on my list", "and open the first one"]
    assert set(record["finished"]) == {"what is on my list", "and open the first one"}


@pytest.mark.asyncio
async def test_a_request_that_only_looked_things_up_can_still_be_extended(harness):
    record = started_calls()
    session, release = await wire(harness, record)
    await session._handle_addressed("what did I do yesterday")
    await let_run()
    session._orchestrator_instance().current_turn = TurnState(utterance="x", tool_calls=[{"name": "look_back"}, {"name": "find_agent_tasks"}])
    await session._handle_addressed("and the day before")
    await let_run()
    release.set()
    await harness.settle()
    assert record["finished"] == ["what did I do yesterday and the day before"]


@pytest.mark.asyncio
async def test_speech_after_a_finished_request_starts_a_new_one(harness):
    record = started_calls()
    session, release = await wire(harness, record, hold=False)
    await session._handle_addressed("what is on my list")
    await harness.settle()
    await session._handle_addressed("and what about tomorrow")
    await harness.settle()
    assert record["finished"] == ["what is on my list", "and what about tomorrow"]


@pytest.mark.parametrize(
    "turn,expected",
    [
        (TurnState(), False),
        (TurnState(tool_calls=[{"name": "look_back"}, {"name": "find_agent_tasks"}]), False),
        (TurnState(tool_calls=[{"name": "start_agent_task"}]), True),
        (TurnState(tool_calls=[{"name": "manage_agent_tasks"}]), True),
        (TurnState(tool_calls=[{"name": "look_back"}, {"name": "show"}]), True),
        (TurnState(said=["Hello."]), True),
        (TurnState(awaiting_confirmation=True), True),
        (TurnState(started_task_ids=["t-1"]), True),
    ],
)
def test_only_a_turn_that_changed_nothing_counts_as_free_of_side_effects(turn, expected):
    assert turn.has_side_effects() is expected


def pane_errors(session):
    return [action["label"] for action in session._activity.snapshot(thinking=False, question=None)["actions"] if action["status"] == "failed"]


@pytest.mark.asyncio
async def test_a_failed_listening_check_is_shown_once_and_again_only_after_a_check_has_worked(harness):
    session = harness.build(entry_mode="ambient")

    async def undecided(utterance, model, *, assistant_speaking, recent_exchange):
        return None

    working = harness.classifier.is_addressed
    harness.classifier.is_addressed = undecided
    await process(harness, "please open the quarterly report now", score=0.9)
    await process(harness, "please open the quarterly report again", score=0.9)
    assert [entry[0] for entry in log(harness)] == ["listening_check_failed", "listening_check_failed"] and len(pane_errors(session)) == 1
    assert "could not tell whether what it just heard was meant for it" in pane_errors(session)[0]
    harness.classifier.is_addressed = working
    harness.classifier.verdicts = [False]
    await process(harness, "I wonder what we should have for dinner tonight", score=0.9)
    harness.classifier.is_addressed = undecided
    await process(harness, "please open the quarterly report once more", score=0.9)
    assert len(pane_errors(session)) == 2
