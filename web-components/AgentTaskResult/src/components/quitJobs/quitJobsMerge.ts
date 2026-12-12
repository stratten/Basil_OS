import type { BackgroundJob } from '../../services/backgroundJobsApi';
import type { RunningBackgroundJob } from './quitJobsApi';

/** One row of the Quit window. A job is running when the row first appears. When it ends, the row stays and says how it ended, so a list the person is reading never loses a row under the pointer. */
export type QuitJob = RunningBackgroundJob;

export const JOBS_UPDATED_EVENT = 'background_jobs_updated';

export function isRunning(job: BackgroundJob): boolean {
  return job.status === 'running';
}

/** The chain and job list of a `background_jobs_updated` event, or null for any other event or a malformed one. */
export function parseJobsUpdate(event: { event_type?: string; [key: string]: unknown }): { rootTaskId: string; jobs: BackgroundJob[] } | null {
  if (event.event_type !== JOBS_UPDATED_EVENT) return null;
  if (typeof event.root_task_id !== 'string' || !event.root_task_id || !Array.isArray(event.jobs)) return null;
  return { rootTaskId: event.root_task_id, jobs: event.jobs as BackgroundJob[] };
}

/**
 * Applies the jobs the backend just published for one chain. A job the window already shows takes its new state: status, latest output, line count, and how it ended. A running job it has not seen, such as one a task started while the window was open, is added at the end. A job the chain no longer lists was dismissed or cleared with its task, so its row goes. A published job that is not running and is not yet shown is ignored, because there is nothing left to decide about it.
 */
export function applyChainUpdate(current: readonly QuitJob[], rootTaskId: string, published: readonly BackgroundJob[]): QuitJob[] {
  const publishedById = new Map(published.map(job => [job.job_id, job]));
  const shownIds = new Set(current.map(job => job.job_id));
  const next: QuitJob[] = [];
  for (const job of current) {
    if (job.root_task_id !== rootTaskId) {
      next.push(job);
      continue;
    }
    const update = publishedById.get(job.job_id);
    if (update) next.push({ ...job, ...update, root_task_id: rootTaskId });
  }
  for (const job of published) {
    if (!shownIds.has(job.job_id) && isRunning(job)) next.push({ ...job, root_task_id: rootTaskId });
  }
  return next;
}

/**
 * Applies a fresh read of every running job, taken after the live connection came back. Running jobs take their current state and new ones are added. A row that was running but is missing from the read ended while the window could not hear about it, and how it ended is unknown, so the row goes. A row that already shows an ended job stays as it was.
 */
export function applyRunningSnapshot(current: readonly QuitJob[], running: readonly QuitJob[]): QuitJob[] {
  const runningById = new Map(running.map(job => [job.job_id, job]));
  const shownIds = new Set(current.map(job => job.job_id));
  const next: QuitJob[] = [];
  for (const job of current) {
    const fresh = runningById.get(job.job_id);
    if (fresh) next.push({ ...job, ...fresh });
    else if (!isRunning(job)) next.push(job);
  }
  for (const job of running) {
    if (!shownIds.has(job.job_id)) next.push(job);
  }
  return next;
}
