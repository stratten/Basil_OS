"""Process-lifetime registry for long-running commands that an Agent Task starts and checks on later.

``run_shell_process`` waits for a command to end under a 60-second ceiling, so a test suite, build, or download cannot run through it. A background job is started with the same approval and working-directory rules, runs in its own session with its output going to a log file in the task's workspace, and is supervised here until it exits, is stopped, or reaches a limit. Jobs are keyed by the chain's root task id, so a later turn of the same task can check on a job an earlier turn started. Jobs end when the task chain is canceled or archived and when Basil quits, except a job the person chose to keep running at quit: it is recorded in a manifest beside its log and adopted again on the next launch (see ``background_job_persistence``).
"""

from __future__ import annotations

import asyncio
import codecs
import contextlib
import logging
import os
import re
import signal
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from api.core.runtime import safe_spawn
from api.core.security.secret_redaction import redact_secrets
from .background_job_persistence import (
    KEPT_JOB_MAX_RUNTIME_SECONDS,
    MANIFEST_SUFFIX,
    QUIT_DECISION_TTL_SECONDS,
    AdoptedProcess,
    exit_path_for,
    manifest_path_for,
    process_start_time,
    read_manifest,
    wrap_argv,
    write_manifest,
)
from .shell_live_output import LiveOutputPreview
from .shell_process_runner import keep_inherited_path_in_login_shell, resolve_executable

logger = logging.getLogger(__name__)

MAX_RUNNING_JOBS_PER_CHAIN = 3
MAX_JOB_RUNTIME_SECONDS = 24 * 60 * 60
MAX_LOG_BYTES = 50 * 1024 * 1024
MAX_FINISHED_JOBS_PER_CHAIN = 20
OUTPUT_POLL_SECONDS = 2.0
MAX_BYTES_READ_PER_POLL = 256 * 1024
TERMINATE_GRACE_SECONDS = 3.0
STOP_WAIT_SECONDS = 10.0
LOG_DIRECTORY_NAME = "background_jobs"
DEFAULT_TAIL_CHARS = 4_000
MIN_TAIL_CHARS = 200
MAX_TAIL_CHARS = 20_000

_ANSI_ESCAPE_PATTERN = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
_STATUS_FOR_STOP_REASON = {"timed_out": "timed_out", "log_limit": "log_limit"}
JOBS_UPDATED_EVENT = "background_jobs_updated"
STOPPED_BY_USER = "stopped_by_user"

JobsPublisher = Callable[[str, List[Dict[str, Any]]], Awaitable[None]]


async def broadcast_jobs(root_task_id: str, jobs: List[Dict[str, Any]]) -> None:
    """Tell connected task windows what a chain's background jobs look like now. Never raises."""
    try:
        from api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster import (
            AgentTaskEventBroadcaster,
        )

        await AgentTaskEventBroadcaster().broadcast({
            "event_type": JOBS_UPDATED_EVENT,
            "root_task_id": root_task_id,
            "agent_task_id": root_task_id,
            "jobs": jobs,
        })
    except Exception:
        logger.debug("Background job update broadcast failed", exc_info=True)


class BackgroundJobLimitError(RuntimeError):
    """Raised when a task chain already has the most background jobs it may run at once."""


def clamp_tail_chars(requested: Optional[int]) -> int:
    """How much of a job's output to return: the default when unspecified, otherwise within the allowed range."""
    if not isinstance(requested, int) or isinstance(requested, bool) or requested <= 0:
        return DEFAULT_TAIL_CHARS
    return max(MIN_TAIL_CHARS, min(MAX_TAIL_CHARS, requested))


def _signal_group(pid: int, sig: int) -> None:
    """Signal the job's process group, falling back to the process itself when the group does not exist yet."""
    try:
        os.killpg(pid, sig)
        return
    except PermissionError:
        return
    except ProcessLookupError:
        pass
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.kill(pid, sig)


@dataclass
class BackgroundJob:
    """One command an Agent Task started in the background."""

    job_id: str
    root_task_id: str
    agent_task_id: str
    label: str
    command_echo: str
    cwd: str
    log_path: str
    pid: int
    started_at: float
    status: str = "running"
    exit_code: Optional[int] = None
    stop_reason: Optional[str] = None
    finished_at: Optional[float] = None
    latest_line: str = ""
    line_count: int = 0
    last_output_at: float = 0.0
    announced: bool = False
    dismissed: bool = False
    finished: asyncio.Event = field(default_factory=asyncio.Event, repr=False)
    process: Any = field(default=None, repr=False)
    wait_task: Any = field(default=None, repr=False)
    supervisor: Any = field(default=None, repr=False)
    read_offset: int = field(default=0, repr=False)
    decoder: Any = field(default_factory=lambda: codecs.getincrementaldecoder("utf-8")(errors="replace"), repr=False)
    preview: Any = field(default=None, repr=False)
    exit_path: str = field(default="", repr=False)
    process_started_at: Optional[float] = field(default=None, repr=False)
    deadline_seconds: Optional[float] = field(default=None, repr=False)
    line_count_base: int = field(default=0, repr=False)

    @property
    def is_running(self) -> bool:
        return self.status == "running"

    def runtime_seconds(self) -> float:
        return max(0.0, (self.finished_at or time.time()) - self.started_at)


class BackgroundJobManager:
    """Starts, supervises, and stops background jobs, and answers the questions the agent's tools ask about them."""

    def __init__(
        self,
        *,
        max_running_jobs: int = MAX_RUNNING_JOBS_PER_CHAIN,
        max_runtime_seconds: float = MAX_JOB_RUNTIME_SECONDS,
        kept_max_runtime_seconds: float = KEPT_JOB_MAX_RUNTIME_SECONDS,
        max_log_bytes: int = MAX_LOG_BYTES,
        max_finished_jobs: int = MAX_FINISHED_JOBS_PER_CHAIN,
        poll_seconds: float = OUTPUT_POLL_SECONDS,
        terminate_grace_seconds: float = TERMINATE_GRACE_SECONDS,
        publisher: Optional[JobsPublisher] = None,
    ) -> None:
        self._max_running_jobs = max_running_jobs
        self._max_runtime_seconds = max_runtime_seconds
        self._kept_max_runtime_seconds = kept_max_runtime_seconds
        self._max_log_bytes = max_log_bytes
        self._max_finished_jobs = max_finished_jobs
        self._poll_seconds = poll_seconds
        self._terminate_grace_seconds = terminate_grace_seconds
        self._publisher: JobsPublisher = publisher or broadcast_jobs
        self._publish_tasks: set[asyncio.Task] = set()
        self._jobs: Dict[str, Dict[str, BackgroundJob]] = {}
        self._start_lock = asyncio.Lock()
        self._kept_job_ids: set[str] = set()
        self._quit_decision_at: Optional[float] = None

    # ---------------------------
    # Starting
    # ---------------------------
    async def start(
        self,
        *,
        root_task_id: str,
        agent_task_id: str,
        argv: Sequence[str],
        cwd: Optional[str],
        env: Mapping[str, str],
        label: str,
        command_echo: str,
        log_directory: Path,
    ) -> BackgroundJob:
        """Spawn ``argv`` in its own session with output going to a log file. The caller has already approved the command and validated ``cwd``.

        Raises BackgroundJobLimitError when the chain is at its limit, and lets FileNotFoundError, NotADirectoryError, PermissionError, and other OSError from the spawn propagate.
        """
        async with self._start_lock:
            if len(self.running_jobs_for(root_task_id)) >= self._max_running_jobs:
                raise BackgroundJobLimitError(
                    f"This task already has {self._max_running_jobs} background jobs running, which is the most it may run at once. Check on them or stop one before starting another."
                )
            job_id = f"job-{uuid.uuid4().hex[:8]}"
            log_directory.mkdir(parents=True, exist_ok=True)
            log_path = log_directory / f"{job_id}.log"
            exit_path = exit_path_for(log_path)
            # The wrapper runs through /bin/sh, which reports a missing command as exit 127 instead of failing the spawn, so the command is resolved first, exactly as execvp would.
            resolve_executable(str(argv[0]), cwd=cwd, env=env)
            try:
                with open(log_path, "ab") as log_handle:
                    with contextlib.suppress(OSError):
                        os.chmod(log_path, 0o600)
                    process = await safe_spawn.create_subprocess_exec(
                        *wrap_argv(keep_inherited_path_in_login_shell(argv, env), exit_path, self._kept_max_runtime_seconds),
                        cwd=cwd or None,
                        env=dict(env),
                        start_new_session=True,
                        stdin=asyncio.subprocess.DEVNULL,
                        stdout=log_handle,
                        stderr=log_handle,
                    )
            except BaseException:
                with contextlib.suppress(OSError):
                    log_path.unlink()
                raise
            job = BackgroundJob(
                job_id=job_id,
                root_task_id=root_task_id,
                agent_task_id=agent_task_id,
                label=label,
                command_echo=command_echo,
                cwd=cwd or "",
                log_path=str(log_path),
                pid=process.pid,
                started_at=time.time(),
                exit_path=str(exit_path),
                process_started_at=process_start_time(process.pid),
            )
            job.process = process
            job.wait_task = asyncio.create_task(process.wait())
            job.preview = LiveOutputPreview(
                lambda line, count, target=job: self._publish_output(target, line, count),
                redact=redact_secrets,
                interval_seconds=0.0,
            )
            self._jobs.setdefault(root_task_id, {})[job_id] = job
            job.supervisor = asyncio.create_task(self._supervise(job))
            self._notify(root_task_id)
            return job

    # ---------------------------
    # Queries
    # ---------------------------
    def get(self, root_task_id: str, job_id: str) -> Optional[BackgroundJob]:
        return self._jobs.get(root_task_id, {}).get(job_id)

    def jobs_for(self, root_task_id: str) -> List[BackgroundJob]:
        """The chain's jobs, oldest first."""
        return sorted(self._jobs.get(root_task_id, {}).values(), key=lambda job: job.started_at)

    def running_jobs_for(self, root_task_id: str) -> List[BackgroundJob]:
        return [job for job in self.jobs_for(root_task_id) if job.is_running]

    def has_unannounced_exit(self, root_task_id: str) -> bool:
        """True when a job of this chain has ended and the agent has not yet been told."""
        return any(not job.is_running and not job.announced for job in self._jobs.get(root_task_id, {}).values())

    def take_unannounced_exits(self, root_task_id: str) -> List[BackgroundJob]:
        """The jobs that ended since the agent last heard, marked as announced so the same ending never wakes a wait twice."""
        ended = [job for job in self.jobs_for(root_task_id) if not job.is_running and not job.announced]
        for job in ended:
            job.announced = True
        return ended

    def latest_output(self, root_task_id: str) -> Optional[Tuple[str, int]]:
        """The newest output line, with the line count, of the running job that printed most recently, or None when no running job has printed."""
        printing = [job for job in self.running_jobs_for(root_task_id) if job.latest_line]
        if not printing:
            return None
        newest = max(printing, key=lambda job: job.last_output_at)
        return newest.latest_line, newest.line_count

    def read_output_tail(self, job: BackgroundJob, max_chars: int) -> Tuple[str, bool]:
        """The end of the job's log with terminal escapes removed and credentials redacted, and whether earlier output was left out."""
        try:
            size = os.path.getsize(job.log_path)
        except OSError:
            return "", False
        window = max_chars * 4
        try:
            with open(job.log_path, "rb") as handle:
                if size > window:
                    handle.seek(size - window)
                raw = handle.read(window)
        except OSError:
            return "", False
        text = redact_secrets(_ANSI_ESCAPE_PATTERN.sub("", raw.decode("utf-8", errors="replace")))
        return text[-max_chars:], size > window or len(text) > max_chars

    def describe(self, job: BackgroundJob, *, tail_chars: Optional[int] = None) -> Dict[str, Any]:
        """The job as the agent sees it. Pass ``tail_chars`` to include the end of its output."""
        entry: Dict[str, Any] = {
            "job_id": job.job_id,
            "label": job.label,
            "status": job.status,
            "exit_code": job.exit_code,
            "stop_reason": job.stop_reason,
            "runtime_seconds": round(job.runtime_seconds()),
            "pid": job.pid,
            "cwd": job.cwd,
            "command_echo": job.command_echo,
            "log_path": job.log_path,
            "line_count": job.line_count,
            "latest_line": job.latest_line,
        }
        if tail_chars is not None:
            tail, truncated = self.read_output_tail(job, tail_chars)
            entry["output_tail"] = tail
            entry["output_truncated"] = truncated
        return entry

    # ---------------------------
    # Stopping
    # ---------------------------
    async def stop(self, root_task_id: str, job_id: str, *, by_user: bool = False) -> Optional[BackgroundJob]:
        """Stop one job of this chain and wait for it to end. Returns None for an unknown job; a job that already ended is returned unchanged.

        The agent's own stop is already known to it, so it never wakes a wait. A stop by the user is not, so the ending is left unannounced and the agent's next wait or check reports it, with the reason ``stopped_by_user``.
        """
        job = self.get(root_task_id, job_id)
        if job is None:
            return None
        if not by_user:
            job.announced = True
        await self._stop_job(job, STOPPED_BY_USER if by_user else "stopped")
        return job

    async def stop_chain(self, root_task_id: str) -> int:
        """Stop every running job of the chain and forget the chain. Returns how many were running.

        Windows hear about it only when the chain had jobs to forget. Archiving or canceling a chain that never ran one calls this too, and an update for a chain with nothing to show changes nothing on screen while still naming the chain's task id to every connected window.
        """
        running = self.running_jobs_for(root_task_id)
        await asyncio.gather(*(self._stop_job(job, "stopped") for job in running), return_exceptions=True)
        had_jobs = bool(self._jobs.pop(root_task_id, None))
        if had_jobs:
            self._notify(root_task_id)
        return len(running)

    def dismiss(self, root_task_id: str, job_id: str) -> Optional[BackgroundJob]:
        """Hide a finished job from the person's job list. A running job cannot be dismissed, and an unknown job returns None."""
        job = self.get(root_task_id, job_id)
        if job is None or job.is_running:
            return job
        job.dismissed = True
        self._notify(root_task_id)
        return job

    # ---------------------------
    # What the person sees
    # ---------------------------
    @staticmethod
    def ui_view(job: BackgroundJob) -> Dict[str, Any]:
        """The job as the task window shows it: no log path, no pid, and times as epoch seconds so the window can tick the clock itself."""
        return {
            "job_id": job.job_id,
            "label": job.label,
            "command_echo": job.command_echo,
            "status": job.status,
            "exit_code": job.exit_code,
            "stop_reason": job.stop_reason,
            "started_at": job.started_at,
            "finished_at": job.finished_at,
            "latest_line": job.latest_line,
            "line_count": job.line_count,
        }

    def ui_snapshot(self, root_task_id: str) -> List[Dict[str, Any]]:
        """The chain's jobs that the person has not dismissed, oldest first."""
        return [self.ui_view(job) for job in self.jobs_for(root_task_id) if not job.dismissed]

    def _notify(self, root_task_id: str) -> None:
        """Publish the chain's current job list in the background. Never raises, and does nothing outside a running event loop."""
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task = loop.create_task(self._publisher(root_task_id, self.ui_snapshot(root_task_id)))
        self._publish_tasks.add(task)
        task.add_done_callback(self._publish_done)

    def _publish_done(self, task: asyncio.Task) -> None:
        self._publish_tasks.discard(task)
        if not task.cancelled() and task.exception() is not None:
            logger.debug("Background job update could not be published", exc_info=task.exception())

    def running_jobs_all(self) -> List[BackgroundJob]:
        """Every running job of every chain, oldest first."""
        return sorted((job for jobs in self._jobs.values() for job in jobs.values() if job.is_running), key=lambda job: job.started_at)

    def record_quit_decision(self, keep_job_ids: Sequence[str]) -> List[str]:
        """Remember which running jobs the person chose to keep alive through the quit that follows, and write each one's manifest. Returns the ids kept; an id that is not a running job is ignored.

        The decision lapses after ``QUIT_DECISION_TTL_SECONDS``, so a quit that never happens exposes nothing: the jobs are stopped by the next shutdown as usual. A job that is running but not kept has any older manifest removed.
        """
        wanted = {str(job_id) for job_id in keep_job_ids}
        kept: List[str] = []
        for job in self.running_jobs_all():
            if job.job_id in wanted and job.process is not None and job.exit_path:
                try:
                    write_manifest(job=job, exit_path=job.exit_path, process_started_at=job.process_started_at)
                except OSError:
                    logger.warning("Background job %s could not be recorded for the next launch, so it will be stopped", job.job_id, exc_info=True)
                    continue
                kept.append(job.job_id)
            else:
                self._remove_manifest(job)
        self._kept_job_ids = set(kept)
        self._quit_decision_at = time.monotonic()
        return kept

    def _kept_now(self) -> set[str]:
        """The ids the person chose to keep, while that decision is still fresh."""
        if self._quit_decision_at is None or time.monotonic() - self._quit_decision_at > QUIT_DECISION_TTL_SECONDS:
            return set()
        return self._kept_job_ids

    def _remove_manifest(self, job: BackgroundJob) -> None:
        with contextlib.suppress(OSError):
            manifest_path_for(job.log_path).unlink()

    async def adopt_kept_jobs(self, workspaces_root: Path) -> int:
        """Take back the jobs a previous run kept alive through its quit. Returns how many were adopted or finished from their exit file.

        Each manifest under ``<workspaces_root>/*/background_jobs/`` is read. A malformed one is deleted. A job whose process is no longer the recorded one is still registered, as a finished job built from its exit file, so the person sees how it ended. The manifest stays until the job finishes, so a backend that dies while the job runs adopts it again next time.
        """
        adopted = 0
        for path in sorted(workspaces_root.glob(f"*/{LOG_DIRECTORY_NAME}/*{MANIFEST_SUFFIX}")):
            record = read_manifest(path)
            if record is None:
                with contextlib.suppress(OSError):
                    path.unlink()
                continue
            root_task_id = str(record["root_task_id"])
            job_id = str(record["job_id"])
            if self.get(root_task_id, job_id) is not None:
                continue
            started_at = float(record["started_at"])
            process = AdoptedProcess(
                pid=int(record["pid"]),
                exit_path=str(record["exit_path"]),
                expected_start_time=record.get("process_started_at"),
                poll_seconds=self._poll_seconds,
            )
            job = BackgroundJob(
                job_id=job_id,
                root_task_id=root_task_id,
                agent_task_id=str(record["agent_task_id"]),
                label=str(record["label"]),
                command_echo=str(record["command_echo"]),
                cwd=str(record["cwd"]),
                log_path=str(record["log_path"]),
                pid=int(record["pid"]),
                started_at=started_at,
                latest_line=str(record["latest_line"]),
                line_count=int(record["line_count"]),
                read_offset=int(record["read_offset"]),
                exit_path=str(record["exit_path"]),
                process_started_at=record.get("process_started_at"),
                line_count_base=int(record["line_count"]),
                deadline_seconds=max(0.0, self._kept_max_runtime_seconds - (time.time() - started_at)),
            )
            job.process = process
            job.wait_task = asyncio.create_task(process.wait())
            job.preview = LiveOutputPreview(
                lambda line, count, target=job: self._publish_output(target, line, count),
                redact=redact_secrets,
                interval_seconds=0.0,
            )
            self._jobs.setdefault(root_task_id, {})[job_id] = job
            job.supervisor = asyncio.create_task(self._supervise(job))
            self._notify(root_task_id)
            adopted += 1
        return adopted

    async def stop_all(self) -> int:
        """Stop every running job of every chain, for shutdown, except a job the person chose to keep running. Returns how many were stopped."""
        kept = self._kept_now()
        running = [job for jobs in self._jobs.values() for job in jobs.values() if job.is_running and job.job_id not in kept]
        await asyncio.gather(*(self._stop_job(job, "stopped") for job in running), return_exceptions=True)
        self._jobs.clear()
        return len(running)

    def kill_all_now(self) -> int:
        """Kill every running job's process group at once, without waiting, for a shutdown that is about to exit the process, except a job the person chose to keep running. Returns how many were killed."""
        kept = self._kept_now()
        killed = 0
        for jobs in self._jobs.values():
            for job in jobs.values():
                process = job.process
                if job.is_running and process is not None and process.returncode is None and job.job_id not in kept:
                    job.stop_reason = job.stop_reason or "stopped"
                    _signal_group(process.pid, signal.SIGKILL)
                    self._remove_manifest(job)
                    killed += 1
        return killed

    async def _stop_job(self, job: BackgroundJob, reason: str) -> None:
        if not job.is_running:
            return
        await self._terminate(job, reason)
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(job.finished.wait(), timeout=STOP_WAIT_SECONDS)

    async def _terminate(self, job: BackgroundJob, reason: str) -> None:
        process = job.process
        if process is None or process.returncode is not None or not job.is_running:
            return
        job.stop_reason = job.stop_reason or reason
        _signal_group(process.pid, signal.SIGTERM)
        done, _pending = await asyncio.wait({job.wait_task}, timeout=self._terminate_grace_seconds)
        # The group is killed even when the leader exited on SIGTERM, because the job may have started children that ignore it.
        _signal_group(process.pid, signal.SIGKILL)
        if not done:
            await asyncio.wait({job.wait_task}, timeout=self._terminate_grace_seconds)

    # ---------------------------
    # Supervision
    # ---------------------------
    async def _supervise(self, job: BackgroundJob) -> None:
        limit = job.deadline_seconds if job.deadline_seconds is not None else self._max_runtime_seconds
        deadline = time.monotonic() + limit
        try:
            while True:
                done, _pending = await asyncio.wait({job.wait_task}, timeout=self._poll_seconds)
                if self._read_new_output(job) and not done:
                    # Output arrived while the job still runs; the poll interval is what keeps these updates to one every couple of seconds.
                    self._notify(job.root_task_id)
                if done:
                    break
                if time.monotonic() >= deadline:
                    await self._terminate(job, "timed_out")
                elif self._log_size(job) > self._max_log_bytes:
                    await self._terminate(job, "log_limit")
            while self._read_new_output(job):
                pass
        except Exception:
            logger.exception("Background job %s could not be supervised to its end", job.job_id)
        finally:
            self._finish(job)

    def _finish(self, job: BackgroundJob) -> None:
        process = job.process
        if process is not None and process.returncode is None and job.job_id in self._kept_now():
            # The person kept this job running past the quit, and its supervisor is ending only because Basil is. Leave the process and its state alone.
            return
        if process is not None and process.returncode is None:
            _signal_group(process.pid, signal.SIGKILL)
        job.exit_code = None if process is None or getattr(process, "unobserved_exit", False) else process.returncode
        job.finished_at = time.time()
        if job.stop_reason is None:
            job.stop_reason = getattr(process, "ended_reason", None)
        job.status = "exited" if job.stop_reason is None else _STATUS_FOR_STOP_REASON.get(job.stop_reason, "stopped")
        self._remove_manifest(job)
        job.finished.set()
        self._prune(job.root_task_id)
        self._notify(job.root_task_id)

    def _read_new_output(self, job: BackgroundJob) -> bool:
        """Feed whatever the job has written since the last read to its preview. Returns True when it read anything."""
        try:
            with open(job.log_path, "rb") as handle:
                handle.seek(job.read_offset)
                data = handle.read(MAX_BYTES_READ_PER_POLL)
        except OSError:
            return False
        if not data:
            return False
        job.read_offset += len(data)
        job.preview.feed(job.decoder.decode(data))
        return True

    def _publish_output(self, job: BackgroundJob, line: str, count: int) -> None:
        job.latest_line = line
        job.line_count = job.line_count_base + count
        job.last_output_at = time.time()

    def _log_size(self, job: BackgroundJob) -> int:
        try:
            return os.path.getsize(job.log_path)
        except OSError:
            return 0

    def _prune(self, root_task_id: str) -> None:
        """Keep the chain's record of ended jobs bounded; running jobs are never dropped."""
        jobs = self._jobs.get(root_task_id)
        if not jobs:
            return
        ended = sorted((job for job in jobs.values() if not job.is_running), key=lambda job: job.finished_at or 0.0)
        for job in ended[: max(0, len(ended) - self._max_finished_jobs)]:
            jobs.pop(job.job_id, None)


_manager: Optional[BackgroundJobManager] = None


def get_background_job_manager() -> BackgroundJobManager:
    """The process-lifetime manager shared by the shell tools, the wait tool, task cancellation, and shutdown."""
    global _manager
    if _manager is None:
        _manager = BackgroundJobManager()
    return _manager


def reset_background_job_manager_for_tests() -> None:
    """Test helper: drop the shared manager so a test starts with no jobs."""
    global _manager
    _manager = None
