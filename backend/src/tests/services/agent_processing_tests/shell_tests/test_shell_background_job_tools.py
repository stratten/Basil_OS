"""ShellService background-job tools: approval parity, chain scoping, limits, checking and stopping."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
import pytest_asyncio

from api.services.agent_processing.lifecycle.execution_graph.service_tools import create_service_tools
from api.services.agent_processing.service_capabilities.service_capability_analyzer import ServiceCapabilityAnalyzer
from api.services.agent_processing.service_capabilities.service_execution_engine import ServiceExecutionEngine
from api.services.agent_processing.shared.agent_runtime_context import (
    reset_current_agent_context,
    set_current_agent_context,
)
from api.services.agent_processing.tools.direct_application_interactions.shared import agent_task_workspace
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    MAX_RUNNING_JOBS_PER_CHAIN,
    get_background_job_manager,
    reset_background_job_manager_for_tests,
)
from api.services.agent_processing.tools.direct_application_interactions.shell.shell_service import ShellService
from api.services.agent_processing.tools.safety.models import ExecutionApprovalOutcome


class _RecordingApprovalService:
    """Answers every approval request with a fixed outcome and remembers what it was asked."""

    def __init__(self, outcome=None, error=None):
        self.outcome = outcome or ExecutionApprovalOutcome(approved=True, reason="Approved by test fixture.")
        self.error = error
        self.requests = []

    async def request_approval_with_outcome(self, command, context=None):
        self.requests.append((command, context or {}))
        if self.error is not None:
            raise self.error
        return self.outcome


@pytest_asyncio.fixture(autouse=True)
async def _isolated_jobs_and_workspace(monkeypatch, tmp_path):
    monkeypatch.setattr(agent_task_workspace, "agent_task_workspaces_root", lambda: tmp_path / "workspaces")
    reset_background_job_manager_for_tests()
    yield
    await get_background_job_manager().stop_all()
    reset_background_job_manager_for_tests()


@pytest.fixture
def in_task():
    """Run the test inside Agent Task turn-1 of chain root-1."""
    token = set_current_agent_context({"agent_task_id": "turn-1", "root_task_id": "root-1"})
    yield
    reset_current_agent_context(token)


def _service(approval=None):
    service = ShellService()
    service._approval_service = approval or _RecordingApprovalService()
    return service


async def _start_sleeper(service, label="sleeper"):
    return await service.start_background_job(command="sleep", args=["60"], label=label, purpose="Hold a process open for a test.")


async def _finished(job_id, root="root-1"):
    job = get_background_job_manager().get(root, job_id)
    await asyncio.wait_for(job.finished.wait(), timeout=20)
    return job


@pytest.mark.asyncio
async def test_start_runs_the_command_after_approval_and_check_reports_the_result(in_task, tmp_path):
    approval = _RecordingApprovalService()
    service = _service(approval)

    started = await service.start_background_job(
        command="bash",
        args=["-c", "echo building; echo done; exit 4"],
        label="Build",
        purpose="Builds the project.",
        whitelist_advice={"recommend": False, "reason": "One-off."},
    )

    assert started["success"] is True
    assert started["started"] is True
    assert started["status"] == "running"
    assert started["label"] == "Build"
    assert started["max_running_jobs"] == MAX_RUNNING_JOBS_PER_CHAIN
    assert "wait_before_checking_again" in started["next_step"]
    log_path = Path(started["log_path"])
    assert log_path.parent == tmp_path / "workspaces" / "root-1" / "background_jobs"

    (command, context) = approval.requests[0]
    assert command.startswith("bash -c")
    assert context["source"] == "shell_service"
    assert context["description"] == "Start background command: bash"
    assert context["purpose"] == "Builds the project."
    assert context["purpose_required"] is True
    assert context["agent_task_id"] == "turn-1"
    assert context["workspace_scope"]["cwd"] == str(tmp_path / "workspaces" / "root-1")

    await _finished(started["job_id"])
    checked = await service.check_background_job(job_id=started["job_id"])

    assert checked["success"] is True
    assert checked["running"] == 0
    entry = checked["jobs"][0]
    assert entry["status"] == "exited"
    assert entry["exit_code"] == 4
    assert entry["output_tail"] == "building\ndone\n"
    assert "Every job has ended" in checked["next_step"]


@pytest.mark.asyncio
async def test_a_denied_command_starts_nothing(in_task):
    denied = ExecutionApprovalOutcome(approved=False, status="user_denied", reason="No.")
    service = _service(_RecordingApprovalService(outcome=denied))

    result = await service.start_background_job(command="sleep", args=["60"], purpose="Test.")

    assert result["success"] is False
    assert result["approval_denied"] is True
    assert result["error_type"] == "user_denied"
    assert get_background_job_manager().jobs_for("root-1") == []


@pytest.mark.asyncio
async def test_an_approval_failure_starts_nothing(in_task):
    service = _service(_RecordingApprovalService(error=RuntimeError("approval channel down")))

    result = await service.start_background_job(command="sleep", args=["60"], purpose="Test.")

    assert result["success"] is False
    assert result["error_type"] == "approval_check_failed"
    assert result["approval_required"] is True
    assert get_background_job_manager().jobs_for("root-1") == []


@pytest.mark.asyncio
async def test_without_a_running_task_every_tool_refuses():
    service = _service()

    for result in (
        await service.start_background_job(command="sleep", args=["60"]),
        await service.check_background_job(),
        await service.stop_background_job(job_id="job-1"),
    ):
        assert result["success"] is False
        assert result["error_type"] == "no_active_task"


@pytest.mark.asyncio
async def test_a_bare_interactive_shell_is_refused(in_task):
    approval = _RecordingApprovalService()
    service = _service(approval)

    result = await service.start_background_job(command="bash")

    assert result["success"] is False
    assert result["error_type"] == "bare_interactive_shell"
    assert approval.requests == []


@pytest.mark.asyncio
async def test_an_unknown_executable_is_reported_and_leaves_no_job(in_task, tmp_path):
    service = _service()

    result = await service.start_background_job(command="definitely-not-a-real-command-xyz", purpose="Test.")

    assert result["success"] is False
    assert result["error_type"] == "executable_not_found"
    assert get_background_job_manager().jobs_for("root-1") == []
    assert list((tmp_path / "workspaces" / "root-1" / "background_jobs").glob("*.log")) == []


@pytest.mark.asyncio
async def test_env_overrides_reach_the_job(in_task):
    service = _service()

    started = await service.start_background_job(
        command="bash",
        args=["-c", "echo $JOB_FLAG"],
        env_overrides={"JOB_FLAG": "switched-on"},
        purpose="Test.",
    )
    await _finished(started["job_id"])
    checked = await service.check_background_job(job_id=started["job_id"])

    assert checked["jobs"][0]["output_tail"] == "switched-on\n"


@pytest.mark.asyncio
async def test_a_task_may_run_only_so_many_jobs_at_once(in_task):
    service = _service()
    for index in range(MAX_RUNNING_JOBS_PER_CHAIN):
        started = await _start_sleeper(service, label=f"sleeper-{index}")
        assert started["success"] is True

    refused = await _start_sleeper(service, label="one-too-many")

    assert refused["success"] is False
    assert refused["error_type"] == "background_job_limit"
    assert len(get_background_job_manager().running_jobs_for("root-1")) == MAX_RUNNING_JOBS_PER_CHAIN


@pytest.mark.asyncio
async def test_check_without_a_job_id_lists_every_job_with_its_latest_line(in_task):
    service = _service()
    running = await service.start_background_job(
        command="bash", args=["-c", "echo step-one; sleep 60"], label="Slow", purpose="Test."
    )
    job = get_background_job_manager().get("root-1", running["job_id"])
    for _ in range(500):
        if job.latest_line == "step-one":
            break
        await asyncio.sleep(0.02)
    ended = await service.start_background_job(command="bash", args=["-c", "echo quick"], label="Quick", purpose="Test.")
    await _finished(ended["job_id"])

    listing = await service.check_background_job()

    assert listing["success"] is True
    assert listing["running"] == 1
    by_label = {entry["label"]: entry for entry in listing["jobs"]}
    assert by_label["Slow"]["status"] == "running"
    assert by_label["Slow"]["latest_line"] == "step-one"
    assert by_label["Quick"]["status"] == "exited"
    assert "output_tail" not in by_label["Slow"]
    assert "still running" in listing["next_step"]


@pytest.mark.asyncio
async def test_check_marks_a_finished_job_as_heard_about(in_task):
    service = _service()
    started = await service.start_background_job(command="bash", args=["-c", "echo x"], purpose="Test.")
    await _finished(started["job_id"])
    manager = get_background_job_manager()
    assert manager.has_unannounced_exit("root-1") is True

    await service.check_background_job(job_id=started["job_id"])

    assert manager.has_unannounced_exit("root-1") is False


@pytest.mark.asyncio
async def test_check_honors_the_requested_tail_size(in_task):
    service = _service()
    started = await service.start_background_job(
        command="bash", args=["-c", "for i in $(seq 1 400); do echo line-$i; done"], purpose="Test."
    )
    await _finished(started["job_id"])

    checked = await service.check_background_job(job_id=started["job_id"], tail_chars=200)

    entry = checked["jobs"][0]
    assert len(entry["output_tail"]) <= 200
    assert entry["output_truncated"] is True
    assert entry["output_tail"].rstrip().endswith("line-400")


@pytest.mark.asyncio
async def test_an_unknown_job_id_names_the_jobs_the_task_does_have(in_task):
    service = _service()
    started = await _start_sleeper(service)

    checked = await service.check_background_job(job_id="job-nope")
    stopped = await service.stop_background_job(job_id="job-nope")

    for result in (checked, stopped):
        assert result["success"] is False
        assert result["error_type"] == "background_job_not_found"
        assert started["job_id"] in result["error"]
        assert "Basil restarts" in result["error"]


@pytest.mark.asyncio
async def test_stop_ends_the_job_and_returns_its_final_state(in_task):
    service = _service()
    started = await _start_sleeper(service)

    stopped = await service.stop_background_job(job_id=started["job_id"])

    assert stopped["success"] is True
    assert stopped["job"]["status"] == "stopped"
    assert stopped["job"]["stop_reason"] == "stopped"
    assert "output_tail" in stopped["job"]
    assert get_background_job_manager().running_jobs_for("root-1") == []


@pytest.mark.asyncio
async def test_one_task_cannot_see_or_stop_another_tasks_jobs():
    service = _service()
    token = set_current_agent_context({"agent_task_id": "turn-1", "root_task_id": "root-1"})
    try:
        started = await _start_sleeper(service)
    finally:
        reset_current_agent_context(token)

    token = set_current_agent_context({"agent_task_id": "turn-9", "root_task_id": "root-2"})
    try:
        listing = await service.check_background_job()
        direct = await service.check_background_job(job_id=started["job_id"])
        stopped = await service.stop_background_job(job_id=started["job_id"])
    finally:
        reset_current_agent_context(token)

    assert listing["jobs"] == []
    assert direct["error_type"] == "background_job_not_found"
    assert stopped["error_type"] == "background_job_not_found"
    assert get_background_job_manager().get("root-1", started["job_id"]).is_running


@pytest.mark.asyncio
async def test_a_later_turn_of_the_same_chain_can_check_an_earlier_turns_job():
    service = _service()
    token = set_current_agent_context({"agent_task_id": "turn-1", "root_task_id": "root-1"})
    try:
        started = await _start_sleeper(service)
    finally:
        reset_current_agent_context(token)

    token = set_current_agent_context({"agent_task_id": "turn-2", "root_task_id": "root-1"})
    try:
        checked = await service.check_background_job(job_id=started["job_id"])
    finally:
        reset_current_agent_context(token)

    assert checked["success"] is True
    assert checked["jobs"][0]["status"] == "running"


def test_the_service_publishes_the_three_methods():
    methods = ShellService().get_service_capabilities()["methods"]

    for name in ("start_background_job", "check_background_job", "stop_background_job"):
        assert name in methods
        assert methods[name]["carries_execution_principles"] is False
        assert methods[name]["doc"] and methods[name]["slim_doc"]
    assert "execute_command" in methods
    assert "start_background_job" in methods["execute_command"]["doc"]
    assert "nohup" in methods["start_background_job"]["doc"]


@pytest.mark.asyncio
async def test_the_tool_factory_exposes_typed_tools_and_a_check_works_through_them(in_task):
    shell_service = _service()
    analyzer = ServiceCapabilityAnalyzer(shell_service=shell_service)
    services = analyzer.discover_available_services()
    engine = ServiceExecutionEngine(analyzer)
    engine.register_service("shell_service", shell_service)

    tools = {tool.name: tool for tool in (await create_service_tools(service_execution_engine=engine, capability_analyzer=analyzer, services=services)).tools}

    for name in ("shell_service_start_background_job", "shell_service_check_background_job", "shell_service_stop_background_job"):
        assert name in tools
    properties = tools["shell_service_start_background_job"].args_schema.model_json_schema()["properties"]
    assert {"command", "args", "cwd", "env_overrides", "label", "purpose", "whitelist_advice"} <= set(properties)
    rendered_args = json.dumps(properties["args"])
    assert '"array"' in rendered_args and '"string"' in rendered_args

    payload = json.loads(await tools["shell_service_check_background_job"].ainvoke({}))
    assert payload["success"] is True
    assert payload["result"]["jobs"] == []
