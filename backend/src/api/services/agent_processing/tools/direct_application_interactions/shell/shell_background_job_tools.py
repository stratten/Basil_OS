"""Background-job methods of ShellService: start a long-running command, check on it, and stop it.

``ShellService`` inherits ``BackgroundJobShellMixin``, so each method becomes an agent tool named ``shell_service_<method>`` through the generic service-tool factory. The mixin relies on ShellService's approval service, working-directory validation, secret redaction, and task workspace helpers.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Dict, List, Optional, Tuple

from api.core.security.protected_runtime_paths import (
    PROTECTED_RUNTIME_REFUSAL,
    is_protected_runtime_path,
    log_protected_runtime_refusal,
    references_protected_runtime_path,
)
from api.services.agent_processing.lifecycle.execution_graph.tool_run_watchdog import record_tool_progress
from api.services.agent_processing.shared.agent_runtime_context import get_current_agent_context
from api.services.agent_processing.tools.safety import ExecutionApprovalService
from api.services.agent_processing.tools.safety.whitelist_pattern_selection import advice_pattern
from .background_job_manager import (
    LOG_DIRECTORY_NAME,
    MAX_JOB_RUNTIME_SECONDS,
    MAX_RUNNING_JOBS_PER_CHAIN,
    BackgroundJobLimitError,
    clamp_tail_chars,
    get_background_job_manager,
)
from .shell_command_line_recovery import executable_not_found_message, recover_command_line
from .shell_execution_result import build_approval_failure_result
from .shell_process_runner import NON_INTERACTIVE_ENV_DEFAULTS
from .shell_script_inspection import inspect_command_script, script_changed_since_inspection
from ..shared.agent_task_workspace import resolve_agent_task_workspace

# Applied to every background job before the caller's own overrides. A job's output is read in a log, so Python flushes each write even where the terminal is unavailable (Windows, or BASIL_JOB_TERMINAL=0), and programs that honor NO_COLOR leave out the color codes that would otherwise clutter it.
BACKGROUND_JOB_ENV_DEFAULTS = {"PYTHONUNBUFFERED": "1", "NO_COLOR": "1"}

logger = logging.getLogger(__name__)

START_BACKGROUND_JOB_TOOL_NAME = "shell_service_start_background_job"
STOP_OUTPUT_TAIL_CHARS = 2_000

_START_DOC = (
    "Start a command that needs longer than execute_command's 60-second limit, such as a test suite, a build, a download, or a long script, and keep working while it runs. "
    "It follows the same command rules and approval as execute_command, so send purpose and whitelist_advice. "
    "The job runs in the background with its output written to a log file in this task's workspace, keeps running after this turn ends, and stops when the task is canceled or archived, after 24 hours, or when Basil quits unless the person keeps it running. "
    "It cannot read input, so pass every answer as a flag or a file. A task may run 3 jobs at once. "
    "Do not use nohup, a trailing &, or disown to background a command: Basil could not see or stop it. "
    "After starting, call wait_before_checking_again; the wait ends the moment the job exits. Then call shell_service_check_background_job."
)
_START_SLIM_DOC = (
    "Start a long-running command (test suite, build, download) in the background and keep working. Same command rules and approval as execute_command, so send purpose and whitelist_advice. "
    "Output goes to a log in this task's workspace; the job outlives this turn, stops when the task is canceled or Basil quits unless the person keeps it running, runs at most 24 hours, and cannot read input. At most 3 at once. "
    "Never use nohup, &, or disown. Then use wait_before_checking_again (it ends when the job exits) and shell_service_check_background_job."
)
_CHECK_DOC = (
    "Check on background jobs this task started. With job_id, returns that job's status (running, exited, stopped, timed_out, or log_limit), exit code, runtime, and the end of its output. "
    "Without job_id, lists every job of this task with its status and latest output line. "
    "Between checks use wait_before_checking_again, which ends early the moment a job exits."
)
_CHECK_SLIM_DOC = (
    "Check on this task's background jobs. With job_id: status, exit code, runtime, and the end of its output. Without it: every job with its status and latest output line."
)
_STOP_DOC = (
    "Stop a background job this task started, including everything it launched. Use it when the job is no longer needed or is stuck. Returns the job's final status and the end of its output."
)
_STOP_SLIM_DOC = "Stop one of this task's background jobs, including everything it launched. Returns its final status and the end of its output."

BACKGROUND_JOB_METHOD_CAPABILITIES: Dict[str, Dict[str, Any]] = {
    "start_background_job": {
        "signature": (
            "start_background_job("
            "command: str, args: List[str] = None, cwd: str = None, "
            "env_overrides: Dict[str,str] = None, label: str = None, "
            "purpose: str = None, whitelist_advice: Dict[str,Any] = None) -> Dict"
        ),
        "doc": _START_DOC,
        "slim_doc": _START_SLIM_DOC,
        "carries_execution_principles": False,
        "parameters": {
            "command": {"type": "str", "required": True, "description": "Executable to run (e.g., bash)."},
            "args": {"type": "list", "required": False, "description": "Argument vector."},
            "cwd": {"type": "str", "required": False, "description": "Working directory (allowlist enforced). Omit to use this task's scratch workspace."},
            "env_overrides": {"type": "dict", "required": False, "description": "Explicit environment overrides."},
            "label": {"type": "str", "required": False, "description": "A short name for the job, such as 'API test suite'."},
            "purpose": {"type": "str", "required": False, "description": "One or two plain sentences telling the user what this command does and why. Shown on the approval card."},
            "whitelist_advice": {"type": "dict", "required": False, "description": "Whether the user should let Basil remember this command: {\"recommend\": true or false, \"reason\": \"...\", \"pattern\": \"...\"}."},
        },
        "returns": "Dict {success, job_id, label, status, pid, log_path, cwd, command_echo, next_step} or {success: false, error_type, stderr}",
    },
    "check_background_job": {
        "signature": "check_background_job(job_id: str = None, tail_chars: int = None) -> Dict",
        "doc": _CHECK_DOC,
        "slim_doc": _CHECK_SLIM_DOC,
        "carries_execution_principles": False,
        "parameters": {
            "job_id": {"type": "str", "required": False, "description": "The job to inspect. Omit to list every job of this task."},
            "tail_chars": {"type": "int", "required": False, "description": "How much of the end of the output to return when job_id is given, from 200 to 20000 characters. Default 4000."},
        },
        "returns": "Dict {success, jobs: [{job_id, label, status, exit_code, runtime_seconds, latest_line, output_tail?}], running}",
    },
    "stop_background_job": {
        "signature": "stop_background_job(job_id: str) -> Dict",
        "doc": _STOP_DOC,
        "slim_doc": _STOP_SLIM_DOC,
        "carries_execution_principles": False,
        "parameters": {
            "job_id": {"type": "str", "required": True, "description": "The job to stop."},
        },
        "returns": "Dict {success, job: {job_id, status, exit_code, output_tail}}",
    },
}


class BackgroundJobShellMixin:
    """The background-job tools of ShellService."""

    def _background_job_task_ids(self) -> Tuple[Optional[str], Optional[str]]:
        """The current chain's root task id and the current turn's task id, or (None, None) when no Agent Task is running."""
        context = get_current_agent_context()
        agent_task_id = context.get("agent_task_id") or self._agent_task_id
        root_task_id = context.get("root_task_id") or agent_task_id
        agent = agent_task_id if isinstance(agent_task_id, str) and agent_task_id.strip() else None
        root = root_task_id if isinstance(root_task_id, str) and root_task_id.strip() else None
        return root, agent

    @staticmethod
    def _background_job_error(error_type: str, message: str, *, cwd: Optional[str] = None, command_echo: str = "") -> Dict[str, Any]:
        return {
            "success": False,
            "error_type": error_type,
            "error": message,
            "stderr": message,
            "exit_code": -1,
            "cwd": cwd or "",
            "command_echo": command_echo,
        }

    async def start_background_job(
        self,
        command: str,
        args: Optional[List[str]] = None,
        cwd: Optional[str] = None,
        env_overrides: Optional[Dict[str, str]] = None,
        label: Optional[str] = None,
        skip_approval_check: bool = False,
        purpose: Optional[str] = None,
        whitelist_advice: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        if not self._initialized:
            await self.initialize()

        command, args = recover_command_line(command, args)
        argv = [command] + (args or [])
        full_command = self._echo_argv(argv)
        command_echo = self._redact_secrets(full_command)

        root_task_id, agent_task_id = self._background_job_task_ids()
        if root_task_id is None:
            return self._background_job_error("no_active_task", "Background jobs belong to an Agent Task, and none is running.", cwd=cwd, command_echo=command_echo)
        if self._is_bare_interactive_shell(command, args):
            return self._background_job_error(
                "bare_interactive_shell",
                'Refusing to run a bare interactive shell. Provide explicit arguments, for example command="bash" with args=["-lc", "<command>"].',
                cwd=cwd,
                command_echo=command_echo,
            )
        env_override_values = [str(value) for value in (env_overrides or {}).values()]
        if references_protected_runtime_path(full_command, cwd, *env_override_values) or (cwd is not None and is_protected_runtime_path(cwd)):
            log_protected_runtime_refusal("background shell command")
            return self._background_job_error("protected_runtime_path", PROTECTED_RUNTIME_REFUSAL, cwd=cwd, command_echo=command_echo)

        safe_cwd, cwd_error = self._resolve_and_validate_cwd(cwd)
        if cwd_error:
            return self._background_job_error("cwd_not_allowed", cwd_error, cwd=cwd, command_echo=command_echo)
        script_inspection = inspect_command_script(command, args, safe_cwd)

        approval_note = ""
        if not skip_approval_check:
            if self._approval_service is None:
                self._approval_service = ExecutionApprovalService(websocket_manager=self._websocket_manager)
            task_workspace = self._default_task_workspace()
            approval_context: Dict[str, Any] = {
                "cwd": cwd,
                "source": "shell_service",
                "description": f"Start background command: {command}",
                "purpose": purpose,
                "whitelist_advice": whitelist_advice,
                "purpose_required": True,
                "workspace_scope": {
                    "argv": [self._redact_secrets(str(part)) for part in argv],
                    "cwd": str(safe_cwd) if safe_cwd is not None else None,
                    "workspace": str(task_workspace) if task_workspace is not None else None,
                    "has_env_overrides": bool(env_overrides),
                },
            }
            if script_inspection is not None:
                approval_context["script_path"] = script_inspection.path
                if script_inspection.content is not None:
                    approval_context["script_content"] = script_inspection.content
                    approval_context["script_sha256"] = script_inspection.sha256
                if script_inspection.notice:
                    approval_context["script_notice"] = script_inspection.notice
            if agent_task_id:
                approval_context["agent_task_id"] = agent_task_id
            record_tool_progress(
                agent_task_id=agent_task_id,
                tool_name=START_BACKGROUND_JOB_TOOL_NAME,
                status="approval_waiting",
                progress_kind="approval_requested",
                command_echo=command_echo,
            )
            try:
                approval_outcome = await self._approval_service.request_approval_with_outcome(full_command, context=approval_context)
            except Exception as exc:
                logger.error("Error during background command approval check: %s", exc, exc_info=True)
                failure = self._background_job_error("approval_check_failed", f"Command approval check failed: {exc}", cwd=cwd, command_echo=command_echo)
                failure["approval_required"] = True
                return failure
            if not approval_outcome.approved:
                logger.warning("Background command approval did not allow execution: status=%s reason=%s command=%s", approval_outcome.status, approval_outcome.reason, full_command)
                record_tool_progress(
                    agent_task_id=agent_task_id,
                    tool_name=START_BACKGROUND_JOB_TOOL_NAME,
                    status="returned",
                    progress_kind=approval_outcome.status,
                    command_echo=command_echo,
                    approval_status=approval_outcome.status,
                )
                return build_approval_failure_result(cwd=cwd, command_echo=command_echo, outcome=approval_outcome)
            approval_note = (approval_outcome.user_note or "").strip()
            if approval_outcome.remember:
                try:
                    await self._approval_service.add_to_whitelist(
                        full_command,
                        pattern_type=approval_outcome.pattern_type,
                        description="User-approved background shell command",
                        record_initial_use=True,
                        proposed_pattern=advice_pattern(whitelist_advice),
                    )
                except Exception as exc:
                    logger.warning("Failed to add background command to whitelist: %s", exc)
            record_tool_progress(
                agent_task_id=agent_task_id,
                tool_name=START_BACKGROUND_JOB_TOOL_NAME,
                status="service_running",
                progress_kind="approval_granted",
                command_echo=command_echo,
                approval_status=approval_outcome.status,
            )

        if script_inspection is not None and script_changed_since_inspection(script_inspection):
            return self._background_job_error(
                "script_changed_after_approval",
                f"Refused to run: the script {script_inspection.path} changed after it was shown for approval. Start the job again so the user can review the current script.",
                cwd=str(safe_cwd) if safe_cwd else cwd,
                command_echo=command_echo,
            )

        env = os.environ.copy()
        env.update(NON_INTERACTIVE_ENV_DEFAULTS)
        env.update(BACKGROUND_JOB_ENV_DEFAULTS)
        for key, value in (env_overrides or {}).items():
            if isinstance(key, str) and isinstance(value, str):
                env[key] = value

        try:
            log_directory = resolve_agent_task_workspace(root_task_id) / LOG_DIRECTORY_NAME
        except OSError as exc:
            return self._background_job_error("workspace_unavailable", f"Could not prepare this task's workspace for the job's log: {exc}", cwd=cwd, command_echo=command_echo)

        manager = get_background_job_manager()
        job_label = (label or "").strip() or command_echo[:80]
        try:
            job = await manager.start(
                root_task_id=root_task_id,
                agent_task_id=agent_task_id or root_task_id,
                argv=argv,
                cwd=str(safe_cwd) if safe_cwd else None,
                env=env,
                label=job_label,
                command_echo=command_echo,
                log_directory=log_directory,
            )
        except BackgroundJobLimitError as exc:
            return self._background_job_error("background_job_limit", str(exc), cwd=str(safe_cwd) if safe_cwd else cwd, command_echo=command_echo)
        except FileNotFoundError:
            return self._background_job_error("executable_not_found", executable_not_found_message(command), cwd=str(safe_cwd) if safe_cwd else cwd, command_echo=command_echo)
        except OSError as exc:
            return self._background_job_error("spawn_failed", f"Could not start the background job: {exc}", cwd=str(safe_cwd) if safe_cwd else cwd, command_echo=command_echo)

        record_tool_progress(
            agent_task_id=agent_task_id,
            tool_name=START_BACKGROUND_JOB_TOOL_NAME,
            status="returned",
            progress_kind="background_job_started",
            command_echo=command_echo,
            pid=job.pid,
        )
        result: Dict[str, Any] = {
            "success": True,
            "started": True,
            **manager.describe(job),
            "max_runtime_seconds": MAX_JOB_RUNTIME_SECONDS,
            "max_running_jobs": MAX_RUNNING_JOBS_PER_CHAIN,
            "next_step": (
                "The job is running in the background and keeps running after this turn ends. Call wait_before_checking_again to wait for it: the wait ends as soon as the job exits. "
                "Then call shell_service_check_background_job with this job_id. For a longer wait, use schedule_agent_follow_up and finish the turn; the job survives between turns but stops if the task is canceled or Basil quits, unless the person keeps it running. Do not start the same job twice."
            ),
        }
        if approval_note:
            result["approval_user_note"] = approval_note
            result["user_guidance_with_approval"] = f"The user approved this command and added this guidance: {approval_note}"
        return result

    async def check_background_job(self, job_id: Optional[str] = None, tail_chars: Optional[int] = None) -> Dict[str, Any]:
        root_task_id, _agent_task_id = self._background_job_task_ids()
        if root_task_id is None:
            return self._background_job_error("no_active_task", "Background jobs belong to an Agent Task, and none is running.")
        manager = get_background_job_manager()
        requested = (job_id or "").strip()
        if requested:
            job = manager.get(root_task_id, requested)
            if job is None:
                known = ", ".join(item.job_id for item in manager.jobs_for(root_task_id)) or "none"
                return self._background_job_error("background_job_not_found", f"This task has no background job {requested}. Its jobs: {known}. A job is no longer tracked after Basil restarts.")
            jobs = [job]
        else:
            jobs = manager.jobs_for(root_task_id)
        tail = clamp_tail_chars(tail_chars) if requested else None
        entries = [manager.describe(job, tail_chars=tail) for job in jobs]
        for job in jobs:
            job.announced = True
        running = sum(1 for job in jobs if job.is_running)
        payload: Dict[str, Any] = {"success": True, "jobs": entries, "running": running}
        if not jobs:
            payload["next_step"] = "This task has no background jobs."
        elif running:
            payload["next_step"] = "A job is still running. Use wait_before_checking_again to wait for it, or schedule_agent_follow_up to come back later."
        else:
            payload["next_step"] = "Every job has ended. Read the exit code and output to decide what happened."
        return payload

    async def stop_background_job(self, job_id: str) -> Dict[str, Any]:
        root_task_id, _agent_task_id = self._background_job_task_ids()
        if root_task_id is None:
            return self._background_job_error("no_active_task", "Background jobs belong to an Agent Task, and none is running.")
        manager = get_background_job_manager()
        requested = (job_id or "").strip()
        job = await manager.stop(root_task_id, requested) if requested else None
        if job is None:
            known = ", ".join(item.job_id for item in manager.jobs_for(root_task_id)) or "none"
            return self._background_job_error("background_job_not_found", f"This task has no background job {requested or '(none given)'}. Its jobs: {known}. A job is no longer tracked after Basil restarts.")
        return {"success": True, "job": manager.describe(job, tail_chars=STOP_OUTPUT_TAIL_CHARS)}
