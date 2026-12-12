import { request } from './api';

/** `exited` is a normal end (see `exit_code`); the others are why a job was cut short. */
export type BackgroundJobStatus = 'running' | 'exited' | 'stopped' | 'timed_out' | 'log_limit';

/** One command a task chain started in the background, as the backend publishes it. Times are epoch seconds. */
export interface BackgroundJob {
  job_id: string;
  /** The plain-language purpose the agent gave the command. */
  label: string;
  command_echo: string;
  status: BackgroundJobStatus;
  exit_code: number | null;
  stop_reason: string | null;
  started_at: number;
  finished_at: number | null;
  latest_line: string;
  line_count: number;
}

export interface BackgroundJobsSnapshot {
  root_task_id: string;
  jobs: BackgroundJob[];
}

function base(taskId: string): string {
  return `/api/v1/agent-tasks/${encodeURIComponent(taskId)}/background-jobs`;
}

export function getBackgroundJobs(taskId: string): Promise<BackgroundJobsSnapshot> {
  return request('GET', base(taskId));
}

export function stopBackgroundJob(taskId: string, jobId: string): Promise<BackgroundJobsSnapshot> {
  return request('POST', `${base(taskId)}/${encodeURIComponent(jobId)}/stop`);
}

export function dismissBackgroundJob(taskId: string, jobId: string): Promise<BackgroundJobsSnapshot> {
  return request('POST', `${base(taskId)}/${encodeURIComponent(jobId)}/dismiss`);
}

/** The end of one job's log, as the output window shows it. */
export interface BackgroundJobOutput {
  root_task_id: string;
  job: BackgroundJob;
  /** The tail of the log with terminal escapes removed and credentials redacted. */
  output: string;
  /** True when earlier output was left out. */
  truncated: boolean;
}

export function getBackgroundJobOutput(taskId: string, jobId: string): Promise<BackgroundJobOutput> {
  return request('GET', `${base(taskId)}/${encodeURIComponent(jobId)}/output`);
}
