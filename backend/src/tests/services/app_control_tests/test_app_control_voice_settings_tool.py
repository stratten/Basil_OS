"""The voice orchestrator's settings tool: look-up and cosmetic changes by voice, with every approval-tier setting left to the Settings window."""

import json
from types import SimpleNamespace

import pytest

from api.services.voice_mode.orchestrator.settings_tool import VoiceSettingsInput, create_settings_tool
from api.services.voice_mode.orchestrator.tools import TurnState

PINK = "#FF69B4"


def build(engine):
    turn = TurnState()
    tool = create_settings_tool(SimpleNamespace(settings_engine=lambda: engine), turn)
    return tool, turn


async def run(tool, **arguments):
    return json.loads(await tool.coroutine(**arguments))


@pytest.mark.asyncio
async def test_a_cosmetic_change_is_applied_and_reported_as_an_action(engine, memory_preferences, approvals):
    tool, turn = build(engine)
    result = await run(tool, action="set", changes=[{"key": "appearance.primary_color", "value": PINK}])
    assert result["ok"] and result["applied"]
    assert memory_preferences.current.ui.primary_color_red == pytest.approx(1.0)
    assert approvals.requests == []
    assert turn.actions == [{"kind": "changed_settings", "keys": ["appearance.primary_color"]}]


@pytest.mark.asyncio
async def test_a_behavioral_setting_is_refused_without_asking_for_approval(engine, memory_preferences, approvals):
    tool, turn = build(engine)
    result = await run(tool, action="set", changes=[{"key": "appearance.agent_task_chain_expansion", "value": "multiple"}])
    assert result["refused"] is True and "needs the user's approval" in result["error"] and "show with surface settings" in result["error"]
    assert approvals.requests == [] and memory_preferences.saves == 0 and turn.actions == []


@pytest.mark.asyncio
async def test_one_approval_setting_in_a_batch_refuses_the_whole_batch(engine, memory_preferences, approvals):
    tool, _turn = build(engine)
    result = await run(
        tool,
        action="set",
        changes=[{"key": "appearance.primary_color", "value": PINK}, {"key": "appearance.agent_task_chain_expansion", "value": "multiple"}],
    )
    assert result["refused"] is True
    assert memory_preferences.saves == 0 and approvals.requests == []


@pytest.mark.asyncio
async def test_a_human_only_setting_and_an_unknown_key_are_reported_by_the_engine_not_applied(engine, memory_preferences):
    tool, turn = build(engine)
    human = await run(tool, action="set", changes=[{"key": "security.command_approval", "value": "all"}])
    unknown = await run(tool, action="set", changes=[{"key": "appearance.nope", "value": 1}])
    assert not human["ok"] and not unknown["ok"]
    assert memory_preferences.saves == 0 and turn.actions == []


@pytest.mark.asyncio
async def test_a_made_up_key_is_refused_with_a_pointer_to_list_before_the_engine_is_asked(engine, memory_preferences):
    tool, turn = build(engine)
    result = await run(tool, action="set", changes=[{"key": "history.enabled", "value": False}])
    assert result["ok"] is False and "history.enabled" in result["error"] and "action list" in result["error"]
    assert memory_preferences.saves == 0 and turn.actions == []


@pytest.mark.asyncio
async def test_an_invalid_value_is_reported_and_nothing_is_saved(engine, memory_preferences):
    tool, turn = build(engine)
    result = await run(tool, action="set", changes=[{"key": "appearance.text_scale", "value": 7}])
    assert not result["ok"] and memory_preferences.saves == 0 and turn.actions == []


@pytest.mark.asyncio
async def test_list_and_get_read_without_changing_anything(engine, memory_preferences):
    tool, turn = build(engine)
    listed = await run(tool, action="list", query="text size")
    got = await run(tool, action="get", keys=["appearance.text_scale"])
    missing = await run(tool, action="get")
    assert listed["ok"] and any(item["key"] == "appearance.text_scale" for item in listed["settings"])
    assert got["ok"] and got["settings"][0]["key"] == "appearance.text_scale"
    assert missing["ok"] is False
    assert memory_preferences.saves == 0 and turn.actions == []


@pytest.mark.asyncio
async def test_undo_reverses_the_latest_cosmetic_change(engine, memory_preferences):
    tool, turn = build(engine)
    await run(tool, action="set", changes=[{"key": "appearance.text_scale", "value": 1.25}])
    undone = await run(tool, action="undo")
    assert undone["ok"] and memory_preferences.current.ui.text_scale == pytest.approx(1.0)
    assert turn.actions[-1] == {"kind": "undid_settings_change"}


@pytest.mark.asyncio
async def test_undo_with_nothing_to_undo_says_so(engine):
    tool, turn = build(engine)
    result = await run(tool, action="undo")
    assert result["ok"] is False and turn.actions == []


@pytest.mark.asyncio
async def test_undo_will_not_reverse_a_change_that_needed_approval(engine, memory_preferences):
    tool, turn = build(engine)
    await engine.apply([{"key": "appearance.agent_task_chain_expansion", "value": "multiple"}])
    result = await run(tool, action="undo")
    assert result["refused"] is True and memory_preferences.current.ui.agent_task_chain_expansion == "multiple"
    assert turn.actions == []


@pytest.mark.asyncio
async def test_an_engine_failure_is_reported_without_a_traceback(engine, monkeypatch):
    async def explode(*_args, **_kwargs):
        raise RuntimeError("disk is on fire")

    monkeypatch.setattr(engine, "apply", explode)
    tool, turn = build(engine)
    result = await run(tool, action="set", changes=[{"key": "appearance.text_scale", "value": 1.25}])
    assert result["ok"] is False and "disk is on fire" not in json.dumps(result) and turn.actions == []


def test_the_input_schema_accepts_lists_written_as_text_and_rejects_unknown_actions():
    parsed = VoiceSettingsInput.model_validate({"action": "set", "changes": '[{"key": "appearance.text_scale", "value": 1.25}]', "keys": "appearance.text_scale"})
    assert parsed.changes[0].key == "appearance.text_scale" and parsed.keys == ["appearance.text_scale"]
    with pytest.raises(ValueError):
        VoiceSettingsInput.model_validate({"action": "delete"})
