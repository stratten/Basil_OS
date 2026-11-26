"""Coverage for steering browser AppleScript toward the task's pinned Basil automation window.

The steer must reject a script that drives the browser's frontmost window only when the task has a live automation window, and must leave alone scripts that name a window id, declare foreground intent, or run when there is no pin or the pin cannot be checked.
"""

from __future__ import annotations

import pytest

from api.services.agent_processing.shared.agent_runtime_context import (
    reset_current_agent_context,
    set_current_agent_context,
)
from api.services.agent_processing.tools.direct_application_interactions.applescript_automation import (
    browser_window_steering as steering,
    generic_applescript_service as svc,
)
from api.services.agent_processing.tools.direct_application_interactions.browser_automation import (
    browser_pinned_target as pins,
)
from api.services.agent_processing.tools.direct_application_interactions.browser_automation.browser_target_runtime import (
    BrowserAutomationTarget,
)

WINDOW_ONE_NAVIGATION = (
    'tell application "Google Chrome"\n'
    "    set t to active tab of window 1\n"
    '    set URL of t to "https://example.com"\n'
    '    return execute t javascript "document.title"\n'
    "end tell"
)
PINNED_NAVIGATION = WINDOW_ONE_NAVIGATION.replace("window 1", "window id 397714837")


@pytest.fixture(autouse=True)
def clean_pins():
    pins.clear_pinned_browser_targets()
    yield
    pins.clear_pinned_browser_targets()


@pytest.fixture
def service() -> svc.GenericAppleScriptService:
    return svc.GenericAppleScriptService()


@pytest.fixture
def pinned_chrome_window(monkeypatch):
    """Pin Chrome window 397714837 for the current task chain and report it as still open."""

    token = set_current_agent_context({"agent_task_id": "task-1", "root_task_id": "root-1"})
    pins.pin_browser_target(BrowserAutomationTarget(browser="Chrome", created_by_basil=True, window_id=397714837))
    reply = {"value": (True, "true", "")}

    async def fake_run_applescript(script, timeout_s=30.0):
        reply["script"] = script
        return reply["value"]

    from api.services.agent_processing.tools.direct_application_interactions.browser_automation import browser_runtime

    monkeypatch.setattr(browser_runtime, "run_applescript", fake_run_applescript)
    yield reply
    reset_current_agent_context(token)


@pytest.mark.parametrize(
    "script, expected",
    [
        (WINDOW_ONE_NAVIGATION, ["Chrome"]),
        ('tell application "Safari" to do JavaScript "1" in current tab of front window', ["Safari"]),
        ('tell application "Microsoft Edge" to set URL of active tab of front window to "https://example.com"', ["Edge"]),
        ('tell application "Chrome" to reload active tab of front window', ["Chrome"]),
        ('tell application "Google Chrome" to make new tab at end of tabs of front window', ["Chrome"]),
        (PINNED_NAVIGATION, []),
        ('tell application "Google Chrome" to return URL of active tab of window 1', []),
        ('tell application "Mail" to set theSubject to subject of message 1', []),
        ("", []),
    ],
)
def test_detects_browser_scripts_that_drive_an_unnamed_window(script, expected):
    assert steering.browsers_driven_without_a_window_id(script) == expected


@pytest.mark.asyncio
async def test_a_window_one_script_is_steered_to_the_pinned_window(service, pinned_chrome_window):
    result = await service._steer_browser_script_to_pinned_window(WINDOW_ONE_NAVIGATION)

    assert result is not None
    assert result.success is False
    assert result.approval_denied is False
    assert "window id 397714837" in result.error
    assert "activate" in result.error
    assert result.script_content == WINDOW_ONE_NAVIGATION


@pytest.mark.asyncio
async def test_the_existence_check_never_launches_or_activates_the_browser(service, pinned_chrome_window):
    await service._steer_browser_script_to_pinned_window(WINDOW_ONE_NAVIGATION)

    script = pinned_chrome_window["script"]
    assert 'application "Google Chrome" is running' in script
    assert "exists window id 397714837" in script
    assert "activate" not in script


@pytest.mark.asyncio
async def test_a_script_naming_a_window_id_runs(service, pinned_chrome_window):
    assert await service._steer_browser_script_to_pinned_window(PINNED_NAVIGATION) is None
    assert await service._steer_browser_script_to_pinned_window(
        WINDOW_ONE_NAVIGATION.replace("window 1", "window id 12")
    ) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "script",
    [
        WINDOW_ONE_NAVIGATION.replace('tell application "Google Chrome"\n', 'tell application "Google Chrome"\n    activate\n'),
        WINDOW_ONE_NAVIGATION.replace("window 1", "front window") + '\ndo shell script "open -a \\"Google Chrome\\""',
        WINDOW_ONE_NAVIGATION + '\ntell application "System Events" to keystroke "r"',
    ],
)
async def test_foreground_intent_is_left_to_the_foreground_policy(service, pinned_chrome_window, script):
    assert await service._steer_browser_script_to_pinned_window(script) is None


@pytest.mark.asyncio
async def test_without_a_pinned_window_the_script_runs(service, monkeypatch):
    token = set_current_agent_context({"agent_task_id": "task-2", "root_task_id": "root-2"})
    try:
        assert await service._steer_browser_script_to_pinned_window(WINDOW_ONE_NAVIGATION) is None
    finally:
        reset_current_agent_context(token)


@pytest.mark.asyncio
async def test_a_pin_for_another_browser_does_not_steer_a_chrome_script(service, pinned_chrome_window):
    pins.pin_browser_target(BrowserAutomationTarget(browser="Safari", created_by_basil=True, window_id=55))

    assert await service._steer_browser_script_to_pinned_window(WINDOW_ONE_NAVIGATION) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "check_result",
    [(True, "false", ""), (True, "", ""), (True, "unexpected", ""), (False, "", "osascript failed")],
)
async def test_a_closed_or_unverifiable_pinned_window_does_not_steer(service, pinned_chrome_window, check_result):
    pinned_chrome_window["value"] = check_result

    assert await service._steer_browser_script_to_pinned_window(WINDOW_ONE_NAVIGATION) is None


@pytest.mark.asyncio
async def test_an_error_while_checking_lets_the_script_run(service, pinned_chrome_window, monkeypatch):
    async def exploding_check(script_content):
        raise RuntimeError("lookup failed")

    monkeypatch.setattr(svc, "find_pinned_window_to_steer_toward", exploding_check)

    assert await service._steer_browser_script_to_pinned_window(WINDOW_ONE_NAVIGATION) is None


@pytest.mark.asyncio
async def test_execute_applescript_returns_the_steer_before_any_approval_or_execution(service, pinned_chrome_window, monkeypatch):
    async def no_policy(script_content, context):
        return None

    monkeypatch.setattr(service, "_enforce_browser_foreground_control_policy", no_policy)

    result = await service.execute_applescript(WINDOW_ONE_NAVIGATION, skip_approval_check=False)

    assert result.success is False
    assert "window id 397714837" in result.error
    assert result.output == ""
    assert result.approval_denied is False
    assert result.execution_duration is not None


@pytest.mark.asyncio
async def test_trusted_internal_calls_are_not_steered(service, pinned_chrome_window, monkeypatch):
    steered = {"called": False}

    async def spy(script_content):
        steered["called"] = True
        return None

    monkeypatch.setattr(service, "_steer_browser_script_to_pinned_window", spy)

    async def no_policy(script_content, context):
        return None

    async def stop_before_running(*args, **kwargs):
        raise RuntimeError("stop before osascript")

    monkeypatch.setattr(service, "_enforce_browser_foreground_control_policy", no_policy)
    monkeypatch.setattr(svc.safe_spawn, "create_subprocess_exec", stop_before_running)

    result = await service.execute_applescript('return "hello"', skip_approval_check=True, save_successful_scripts=False)

    assert steered["called"] is False
    assert result.success is False
    assert "stop before osascript" in (result.error or "")


def test_the_prompt_note_names_the_pinned_window(pinned_chrome_window):
    note = steering.pinned_window_prompt_note()

    assert "window id 397714837" in note
    assert "window 1" in note


def test_the_prompt_note_is_empty_without_a_pin():
    token = set_current_agent_context({"agent_task_id": "task-3", "root_task_id": "root-3"})
    try:
        assert steering.pinned_window_prompt_note() == ""
    finally:
        reset_current_agent_context(token)


def test_the_guidance_tells_the_model_to_use_the_window_id(service):
    capabilities = service.get_service_capabilities()

    assert any("window id N" in line for line in capabilities["execution_principles"])
    assert "window id N" in capabilities["supported_methods"]["execute_applescript"]["slim_doc"]
