"""The settings tool is offered only on turns that sound like a settings request, so the small local model sees its usual tool set the rest of the time."""

from types import SimpleNamespace

import pytest
from langchain_core.messages import HumanMessage

from api.services.voice_mode.orchestrator.runtime import VoiceOrchestrator
from api.services.voice_mode.orchestrator.settings_tool import looks_like_settings_request
from api.services.voice_mode.orchestrator.tools import ToolHooks, TurnState, create_orchestrator_tools


@pytest.mark.parametrize(
    "utterance",
    [
        "Make the text in Basil a bit bigger.",
        "Change your accent color to pink.",
        "Switch to dark mode.",
        "Open the settings for my models.",
        "Turn off keeping my screen history.",
        "Undo that.",
        "Use a different font.",
    ],
)
def test_settings_requests_turn_the_tool_on(utterance):
    assert looks_like_settings_request(utterance)


@pytest.mark.parametrize(
    "utterance",
    [
        "Write up a summary of today's standup notes and email it to Sam.",
        "Tell the invoice task to use the blue template.",
        "What's two hundred times fifteen?",
        "",
    ],
)
def test_other_requests_leave_the_tool_off(utterance):
    assert not looks_like_settings_request(utterance)


def test_a_follow_up_keeps_the_tool_for_two_turns_and_then_lets_go():
    assert looks_like_settings_request("A bit more.", ["Make the text bigger.", "Thanks."])
    assert not looks_like_settings_request("A bit more.", ["Make the text bigger.", "Thanks.", "What time is it?"])


def make_hooks():
    return SimpleNamespace(submission_service=lambda: SimpleNamespace())


def test_the_tool_set_has_nine_tools_without_settings_and_ten_with_it():
    without = [tool.name for tool in create_orchestrator_tools(make_hooks(), TurnState(), None)]
    with_settings = [tool.name for tool in create_orchestrator_tools(make_hooks(), TurnState(), None, include_settings=True)]
    assert "app_settings" not in without and len(without) == 9
    assert "app_settings" in with_settings and len(with_settings) == 10
    assert {"say", "ask_to_confirm"} <= set(without)


def test_the_orchestrator_looks_at_its_own_history_for_a_follow_up():
    orchestrator = VoiceOrchestrator(ToolHooks.__new__(ToolHooks))
    assert not orchestrator._settings_requested(TurnState(utterance="A bit more."))
    orchestrator._history = [HumanMessage(content="Make the text bigger.")]
    assert orchestrator._settings_requested(TurnState(utterance="A bit more."))
