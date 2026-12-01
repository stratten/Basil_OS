import { describe, expect, it } from 'vitest';
import { formatJobElapsed, jobOutcome, jobRuntimeSeconds, jobsSummary } from './backgroundJobPresentation';
import { makeBackgroundJob } from './backgroundJobTestData';

describe('background job presentation', () => {
  it('words how each job ended', () => {
    expect(jobOutcome(makeBackgroundJob())).toEqual({ label: 'Running', tone: 'running' });
    expect(jobOutcome(makeBackgroundJob({ status: 'exited', exit_code: 0 }))).toEqual({ label: 'Finished', tone: 'ok' });
    expect(jobOutcome(makeBackgroundJob({ status: 'exited', exit_code: 2 }))).toEqual({ label: 'Failed (exit 2)', tone: 'failed' });
    expect(jobOutcome(makeBackgroundJob({ status: 'exited', exit_code: null }))).toEqual({ label: 'Ended', tone: 'failed' });
    expect(jobOutcome(makeBackgroundJob({ status: 'timed_out' }))).toEqual({ label: 'Timed out', tone: 'failed' });
    expect(jobOutcome(makeBackgroundJob({ status: 'log_limit' })).label).toBe('Stopped: too much output');
  });

  it('tells a stop by the user from a stop by the agent', () => {
    expect(jobOutcome(makeBackgroundJob({ status: 'stopped', stop_reason: 'stopped_by_user' })).label).toBe('Stopped by you');
    expect(jobOutcome(makeBackgroundJob({ status: 'stopped', stop_reason: 'stopped' })).label).toBe('Stopped');
  });

  it('counts a running job up to now and a finished job up to its end', () => {
    expect(jobRuntimeSeconds(makeBackgroundJob({ started_at: 1_000 }), 1_065_900)).toBe(65);
    expect(jobRuntimeSeconds(makeBackgroundJob({ started_at: 1_000, finished_at: 1_030, status: 'exited', exit_code: 0 }), 9_999_000)).toBe(30);
  });

  it('never reports a negative runtime when the clocks disagree', () => {
    expect(jobRuntimeSeconds(makeBackgroundJob({ started_at: 2_000 }), 1_000_000)).toBe(0);
  });

  it('formats elapsed time', () => {
    expect(formatJobElapsed(0)).toBe('0s');
    expect(formatJobElapsed(45)).toBe('45s');
    expect(formatJobElapsed(60)).toBe('1m 00s');
    expect(formatJobElapsed(185)).toBe('3m 05s');
    expect(formatJobElapsed(3_720)).toBe('1h 02m');
    expect(formatJobElapsed(-5)).toBe('0s');
  });

  it('summarizes running and finished jobs', () => {
    const running = makeBackgroundJob({ job_id: 'a' });
    const done = makeBackgroundJob({ job_id: 'b', status: 'exited', exit_code: 0 });
    expect(jobsSummary([running])).toBe('1 running');
    expect(jobsSummary([running, running, done])).toBe('2 running, 1 finished');
    expect(jobsSummary([done])).toBe('1 finished');
    expect(jobsSummary([])).toBe('');
  });
});
