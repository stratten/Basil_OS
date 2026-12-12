import { request } from '../../services/api';
import type { BackgroundJob } from '../../services/backgroundJobsApi';

/** A running job from any task chain, with the chain it belongs to. */
export interface RunningBackgroundJob extends BackgroundJob {
  root_task_id: string;
}

export interface RunningBackgroundJobsResponse {
  jobs: RunningBackgroundJob[];
  /** The most a kept job may run in all, from when it started. */
  kept_max_runtime_seconds: number;
}

export function getRunningBackgroundJobs(): Promise<RunningBackgroundJobsResponse> {
  return request('GET', '/api/v1/agent-tasks/background-jobs/running');
}

/** Tells the backend which running jobs to leave alive through the quit that follows. Every other running job is stopped by that quit. */
export function postQuitDecision(keepJobIds: string[]): Promise<{ kept_job_ids: string[] }> {
  return request('POST', '/api/v1/agent-tasks/background-jobs/quit-decision', { keep_job_ids: keepJobIds });
}
