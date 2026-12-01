import type { BackgroundJob } from '../../services/backgroundJobsApi';

export type BackgroundJobTone = 'running' | 'ok' | 'failed' | 'stopped';

export interface BackgroundJobOutcome {
  /** Short words for the status tag. The meaning never depends on color alone. */
  label: string;
  tone: BackgroundJobTone;
}

const STOPPED_BY_USER = 'stopped_by_user';

/** What happened to a job, in the words the status tag shows. */
export function jobOutcome(job: BackgroundJob): BackgroundJobOutcome {
  switch (job.status) {
    case 'running':
      return { label: 'Running', tone: 'running' };
    case 'exited':
      if (job.exit_code === 0) return { label: 'Finished', tone: 'ok' };
      return { label: job.exit_code === null ? 'Ended' : `Failed (exit ${job.exit_code})`, tone: 'failed' };
    case 'timed_out':
      return { label: 'Timed out', tone: 'failed' };
    case 'log_limit':
      return { label: 'Stopped: too much output', tone: 'failed' };
    default:
      return { label: job.stop_reason === STOPPED_BY_USER ? 'Stopped by you' : 'Stopped', tone: 'stopped' };
  }
}

/** Whole seconds a job has run: up to now while it runs, up to its end once it has finished. Never negative. */
export function jobRuntimeSeconds(job: BackgroundJob, nowMs: number): number {
  const end = job.finished_at ?? nowMs / 1000;
  return Math.max(0, Math.floor(end - job.started_at));
}

/** 45s, 3m 05s, 1h 02m. */
export function formatJobElapsed(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** The count line in the tray header: how many are running and how many have finished. */
export function jobsSummary(jobs: readonly BackgroundJob[]): string {
  const running = jobs.filter(job => job.status === 'running').length;
  const finished = jobs.length - running;
  const parts: string[] = [];
  if (running > 0) parts.push(`${running} running`);
  if (finished > 0) parts.push(`${finished} finished`);
  return parts.join(', ');
}
