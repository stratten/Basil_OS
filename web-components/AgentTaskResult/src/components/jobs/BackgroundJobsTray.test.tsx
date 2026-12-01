// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundJob } from '../../services/backgroundJobsApi';
import { makeBackgroundJob } from './backgroundJobTestData';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let jobs: BackgroundJob[] = [];
const stop = vi.fn();
const dismiss = vi.fn();
vi.mock('../../store/backgroundJobsStore', () => ({
  useBackgroundJobs: () => ({ entry: { jobs, loaded: true }, actions: { stop, dismiss } }),
}));

import BackgroundJobsTray from './BackgroundJobsTray';

describe('BackgroundJobsTray', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000 + 125_000));
    jobs = [];
    stop.mockReset();
    dismiss.mockReset();
    stop.mockResolvedValue(undefined);
    dismiss.mockResolvedValue(undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const render = async () => { await act(async () => { root.render(<BackgroundJobsTray rootTaskId="root-1" />); }); };
  const text = () => container.textContent ?? '';
  const button = (name: string) => [...container.querySelectorAll('button')].find(candidate => candidate.textContent === name) as HTMLButtonElement | undefined;
  const click = async (element: HTMLElement | undefined) => { await act(async () => { element!.click(); }); };

  it('draws nothing while the chain has no jobs', async () => {
    await render();

    expect(container.querySelector('.background-jobs')).toBeNull();
  });

  it('shows a running job with its purpose, runtime, latest output and a Stop button', async () => {
    jobs = [makeBackgroundJob({ started_at: 1_000, latest_line: 'compiling module 4', line_count: 12 })];

    await render();

    expect(container.querySelector('.background-jobs')?.getAttribute('aria-label')).toBe('Background jobs');
    expect(text()).toContain('Run the test suite');
    expect(text()).toContain('Running');
    expect(text()).toContain('2m 05s');
    expect(text()).toContain('compiling module 4');
    expect(text()).toContain('12 lines');
    expect(text()).toContain('1 running');
    expect(button('Stop')).toBeDefined();
    expect(button('Dismiss')).toBeUndefined();
  });

  it('ticks the runtime of a running job every second', async () => {
    jobs = [makeBackgroundJob({ started_at: 1_000 })];
    await render();

    await act(async () => { vi.advanceTimersByTime(3_000); });

    expect(text()).toContain('2m 08s');
  });

  it('stops a job when Stop is pressed', async () => {
    jobs = [makeBackgroundJob()];
    await render();

    await click(button('Stop'));

    expect(stop).toHaveBeenCalledWith('job-1');
  });

  it('says so when a Stop or Dismiss fails, and lets the person try again', async () => {
    jobs = [makeBackgroundJob()];
    stop.mockRejectedValueOnce(new Error('That background job no longer exists.'));
    await render();

    await click(button('Stop'));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('That background job no longer exists.');
    expect(button('Stop')?.disabled).toBe(false);
    await click(button('Stop'));
    expect(stop).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps a finished job, says how it ended, and offers Dismiss instead of Stop', async () => {
    jobs = [makeBackgroundJob({ status: 'exited', exit_code: 1, started_at: 1_000, finished_at: 1_030, latest_line: 'FAILED test_x' })];

    await render();

    expect(text()).toContain('Failed (exit 1)');
    expect(text()).toContain('30s');
    expect(text()).toContain('FAILED test_x');
    expect(text()).toContain('1 finished');
    expect(button('Stop')).toBeUndefined();
    await click(button('Dismiss'));
    expect(dismiss).toHaveBeenCalledWith('job-1');
  });

  it('lists every job, running and finished', async () => {
    jobs = [
      makeBackgroundJob({ job_id: 'a', label: 'Build the app' }),
      makeBackgroundJob({ job_id: 'b', label: 'Download the model', status: 'stopped', stop_reason: 'stopped_by_user', finished_at: 1_010 }),
    ];

    await render();

    expect(container.querySelectorAll('.background-job')).toHaveLength(2);
    expect(text()).toContain('Stopped by you');
    expect(text()).toContain('1 running, 1 finished');
  });

  it('folds to its header row and keeps saying how many are running', async () => {
    jobs = [makeBackgroundJob()];
    await render();
    const toggle = container.querySelector('.background-jobs__toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    await click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.background-jobs__fold')?.getAttribute('aria-hidden')).toBe('true');
    expect(text()).toContain('1 running');
  });

  it('announces for a moment that a job ended while the tray was folded', async () => {
    jobs = [makeBackgroundJob()];
    await render();
    await click(container.querySelector('.background-jobs__toggle') as HTMLElement);
    expect(container.querySelector('.is-announcing')).toBeNull();

    jobs = [makeBackgroundJob({ status: 'exited', exit_code: 0, finished_at: 1_050 })];
    await render();

    expect(container.querySelector('.is-announcing')?.textContent).toBe('1 finished');
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(container.querySelector('.is-announcing')).toBeNull();
  });

  it('does not announce an ending while the tray is open', async () => {
    jobs = [makeBackgroundJob()];
    await render();

    jobs = [makeBackgroundJob({ status: 'exited', exit_code: 0, finished_at: 1_050 })];
    await render();

    expect(container.querySelector('.is-announcing')).toBeNull();
  });

  it('truncates a long purpose and keeps the full command in its tooltip', async () => {
    jobs = [makeBackgroundJob({ label: 'x'.repeat(400), command_echo: 'pytest -q --long-flag' })];

    await render();

    const label = container.querySelector('.background-job__label') as HTMLElement;
    expect(label.textContent).toHaveLength(400);
    expect(label.getAttribute('title')).toBe('pytest -q --long-flag');
  });
});
