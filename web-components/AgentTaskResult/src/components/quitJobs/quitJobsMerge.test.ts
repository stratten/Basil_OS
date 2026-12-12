import { describe, expect, it } from 'vitest';
import { makeBackgroundJob } from '../jobs/backgroundJobTestData';
import { applyChainUpdate, applyRunningSnapshot, parseJobsUpdate, type QuitJob } from './quitJobsMerge';

function job(jobId: string, overrides: Partial<QuitJob> = {}): QuitJob {
  return { ...makeBackgroundJob({ job_id: jobId, label: jobId }), root_task_id: 'root-1', ...overrides };
}

describe('parseJobsUpdate', () => {
  it('reads the chain and jobs of a background jobs event', () => {
    const jobs = [makeBackgroundJob()];

    expect(parseJobsUpdate({ event_type: 'background_jobs_updated', root_task_id: 'root-1', jobs })).toEqual({ rootTaskId: 'root-1', jobs });
  });

  it('rejects other events and malformed ones', () => {
    expect(parseJobsUpdate({ event_type: 'agent_task_progress', root_task_id: 'root-1', jobs: [] })).toBeNull();
    expect(parseJobsUpdate({ event_type: 'background_jobs_updated', jobs: [] })).toBeNull();
    expect(parseJobsUpdate({ event_type: 'background_jobs_updated', root_task_id: '', jobs: [] })).toBeNull();
    expect(parseJobsUpdate({ event_type: 'background_jobs_updated', root_task_id: 'root-1', jobs: 'nope' })).toBeNull();
    expect(parseJobsUpdate({})).toBeNull();
  });
});

describe('applyChainUpdate', () => {
  it('gives a shown job its new output and keeps the chain it belongs to', () => {
    const result = applyChainUpdate([job('a')], 'root-1', [makeBackgroundJob({ job_id: 'a', latest_line: 'Linking', line_count: 4 })]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ job_id: 'a', latest_line: 'Linking', line_count: 4, root_task_id: 'root-1' });
  });

  it('shows how a job ended instead of dropping its row', () => {
    const result = applyChainUpdate([job('a')], 'root-1', [makeBackgroundJob({ job_id: 'a', status: 'exited', exit_code: 1, finished_at: 1_020 })]);

    expect(result[0]).toMatchObject({ status: 'exited', exit_code: 1, finished_at: 1_020 });
  });

  it('adds a running job it has not seen, after the ones it has', () => {
    const result = applyChainUpdate([job('a')], 'root-1', [makeBackgroundJob({ job_id: 'a' }), makeBackgroundJob({ job_id: 'b' })]);

    expect(result.map(entry => entry.job_id)).toEqual(['a', 'b']);
    expect(result[1].root_task_id).toBe('root-1');
  });

  it('does not add a job that is already over', () => {
    const result = applyChainUpdate([job('a')], 'root-1', [makeBackgroundJob({ job_id: 'a' }), makeBackgroundJob({ job_id: 'old', status: 'exited', exit_code: 0, finished_at: 1_005 })]);

    expect(result.map(entry => entry.job_id)).toEqual(['a']);
  });

  it('removes a job of that chain which is no longer listed', () => {
    const result = applyChainUpdate([job('a'), job('b')], 'root-1', [makeBackgroundJob({ job_id: 'b' })]);

    expect(result.map(entry => entry.job_id)).toEqual(['b']);
  });

  it('leaves the jobs of other chains alone', () => {
    const other = job('x', { root_task_id: 'root-2' });

    const result = applyChainUpdate([job('a'), other], 'root-1', []);

    expect(result).toEqual([other]);
  });

  it('does not change the list it was given', () => {
    const current = [job('a')];

    applyChainUpdate(current, 'root-1', [makeBackgroundJob({ job_id: 'a', latest_line: 'x' })]);

    expect(current[0].latest_line).toBe('');
  });
});

describe('applyRunningSnapshot', () => {
  it('updates running jobs and adds new ones', () => {
    const result = applyRunningSnapshot([job('a')], [job('a', { latest_line: 'caught up', line_count: 7 }), job('b')]);

    expect(result.map(entry => entry.job_id)).toEqual(['a', 'b']);
    expect(result[0]).toMatchObject({ latest_line: 'caught up', line_count: 7 });
  });

  it('drops a row that was running but is missing, because how it ended is unknown', () => {
    expect(applyRunningSnapshot([job('a'), job('b')], [job('b')]).map(entry => entry.job_id)).toEqual(['b']);
  });

  it('keeps a row that already shows an ended job', () => {
    const ended = job('a', { status: 'exited', exit_code: 0, finished_at: 1_010 });

    expect(applyRunningSnapshot([ended, job('b')], [job('b')])).toEqual([ended, job('b')]);
  });

  it('shows nothing for an empty read when nothing had ended', () => {
    expect(applyRunningSnapshot([job('a')], [])).toEqual([]);
  });
});
