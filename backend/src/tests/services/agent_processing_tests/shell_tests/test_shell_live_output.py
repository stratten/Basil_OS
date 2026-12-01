"""A long foreground command reports what it is printing while it runs, so the status strip does not read as silence."""

from __future__ import annotations

import sys

import pytest

from api.services.agent_processing.lifecycle.execution_graph.tool_run_watchdog import ActiveToolRunRegistry
from api.services.agent_processing.tools.direct_application_interactions.shell.shell_live_output import (
    MAX_PREVIEW_LINE_CHARS,
    LiveOutputPreview,
)
from api.services.agent_processing.tools.direct_application_interactions.shell.shell_process_runner import run_shell_process


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def _preview(clock, **kwargs):
    published: list[tuple[str, int]] = []
    preview = LiveOutputPreview(lambda line, count: published.append((line, count)), clock=clock, interval_seconds=5.0, **kwargs)
    return preview, published


def test_the_first_line_is_published_at_once_with_its_count():
    clock = _Clock()
    preview, published = _preview(clock)

    preview.feed("collected 76 items\n")

    assert published == [("collected 76 items", 1)]


def test_publishing_is_paced_and_carries_the_newest_line_and_the_total_count():
    clock = _Clock()
    preview, published = _preview(clock)

    preview.feed("one\n")
    clock.now = 1.0
    preview.feed("two\nthree\n")
    assert published == [("one", 1)]

    clock.now = 6.0
    preview.feed("four\n")
    assert published == [("one", 1), ("four", 4)]


def test_nothing_is_republished_when_nothing_new_was_printed():
    clock = _Clock()
    preview, published = _preview(clock)

    preview.feed("same\n")
    clock.now = 10.0
    preview.feed("\n\n")
    preview.feed("   \n")

    assert published == [("same", 1)]


def test_a_line_still_being_written_is_reported_and_completed_by_the_next_piece():
    clock = _Clock()
    preview, published = _preview(clock)

    preview.feed("28 of 7")
    clock.now = 6.0
    preview.feed("6 done\n")

    assert published == [("28 of 7", 0), ("28 of 76 done", 1)]


def test_progress_bars_that_rewrite_one_line_show_their_latest_state():
    clock = _Clock()
    preview, published = _preview(clock)

    preview.feed("10%\r20%\r30%\r")

    assert published[-1][0] == "30%"


def test_terminal_color_codes_are_removed():
    clock = _Clock()
    preview, published = _preview(clock)

    preview.feed("\x1b[32mPASSED\x1b[0m test_a\n")

    assert published == [("PASSED test_a", 1)]


def test_secrets_are_redacted_and_long_lines_are_shortened():
    clock = _Clock()
    preview, published = _preview(clock, redact=lambda text: text.replace("hunter2", "[hidden]"))

    preview.feed("password=hunter2 " + "x" * 400 + "\n")

    [(line, _count)] = published
    assert "hunter2" not in line
    assert line.startswith("password=[hidden]")
    assert len(line) == MAX_PREVIEW_LINE_CHARS
    assert line.endswith("…")


def test_empty_and_failing_publishing_never_raise():
    clock = _Clock()

    def _broken(line: str, count: int) -> None:
        raise RuntimeError("status channel is down")

    preview = LiveOutputPreview(_broken, clock=clock)
    preview.feed("")
    preview.feed("a line\n")

    assert preview.latest_line == "a line"
    assert preview.line_count == 1


def _registry_with_a_running_command(**metadata):
    registry = ActiveToolRunRegistry()
    run = registry.register(run_id="run-1", agent_task_id="task-1", step_id="s1", tool_name="shell_service_execute_command", description="Running project command")
    run.mark("service_running", "output", **metadata)
    return registry


def test_the_strip_message_names_the_latest_output_and_line_count():
    registry = _registry_with_a_running_command(last_output_line="PASSED test_b", output_line_count=12)

    assert registry.assess("run-1").message == "Still working: Running project command. Latest output: PASSED test_b (12 lines so far)"


def test_the_strip_message_is_unchanged_when_the_command_has_printed_nothing():
    registry = _registry_with_a_running_command()

    assert registry.assess("run-1").message == "Still working: Running project command"


def test_a_single_line_has_no_count_suffix():
    registry = _registry_with_a_running_command(last_output_line="starting", output_line_count=1)

    assert registry.assess("run-1").message == "Still working: Running project command. Latest output: starting"


@pytest.mark.asyncio
async def test_the_runner_hands_over_output_while_the_command_is_still_running(tmp_path):
    pieces: list[str] = []
    script = "import sys,time; print('first', flush=True); time.sleep(0.5); print('second', flush=True)"

    outcome = await run_shell_process(
        [sys.executable, "-c", script],
        cwd=str(tmp_path),
        env={"PATH": "/usr/bin:/bin"},
        timeout_seconds=20,
        on_output=pieces.append,
    )

    assert outcome.exit_code == 0
    assert "first" in "".join(pieces) and "second" in "".join(pieces)
    assert "first" in outcome.stdout_bytes.decode()


@pytest.mark.asyncio
async def test_a_failing_output_hook_does_not_disturb_the_command(tmp_path):
    def _broken(text: str) -> None:
        raise RuntimeError("preview exploded")

    outcome = await run_shell_process(
        [sys.executable, "-c", "print('still fine')"],
        cwd=str(tmp_path),
        env={"PATH": "/usr/bin:/bin"},
        timeout_seconds=20,
        on_output=_broken,
    )

    assert outcome.exit_code == 0
    assert "still fine" in outcome.stdout_bytes.decode()
