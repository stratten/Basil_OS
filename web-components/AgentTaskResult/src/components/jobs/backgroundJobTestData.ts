import type { BackgroundJob } from '../../services/backgroundJobsApi';

export function makeBackgroundJob(overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    job_id: 'job-1',
    label: 'Run the test suite',
    command_echo: 'pytest -q',
    status: 'running',
    exit_code: null,
    stop_reason: null,
    started_at: 1_000,
    finished_at: null,
    latest_line: '',
    line_count: 0,
    ...overrides,
  };
}
