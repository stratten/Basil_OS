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
const getBackgroundJobOutput = vi.fn();
vi.mock('../../services/backgroundJobsApi', () => ({
  getBackgroundJobOutput: (...args: unknown[]) => getBackgroundJobOutput(...args),
}));

import BackgroundJobsTray from './BackgroundJobsTray';

describe('BackgroundJobsTray output window', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    jobs = [makeBackgroundJob()];
    stop.mockReset().mockResolvedValue(undefined);
    dismiss.mockReset().mockResolvedValue(undefined);
    getBackgroundJobOutput.mockReset().mockResolvedValue({ root_task_id: 'root-1', job: jobs[0], output: 'hello from the job', truncated: false });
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
  const button = (name: string) => [...document.body.querySelectorAll('button')].find(candidate => candidate.textContent === name) as HTMLButtonElement | undefined;
  const click = async (element: HTMLElement | undefined) => { await act(async () => { element!.click(); }); };

  it('opens the job output from its row and closes it again', async () => {
    await render();
    expect(document.body.querySelector('.job-output')).toBeNull();

    await click(button('View output'));
    expect(document.body.querySelector('.job-output__line-text')?.textContent).toBe('hello from the job');
    expect(getBackgroundJobOutput).toHaveBeenCalledWith('root-1', 'job-1');

    await click(document.body.querySelector<HTMLButtonElement>('.job-output button[aria-label="Close"]') ?? undefined);
    expect(document.body.querySelector('.job-output')).toBeNull();
  });

  it('closes the window when the job it shows is dismissed from inside it', async () => {
    jobs = [makeBackgroundJob({ status: 'exited', exit_code: 0, finished_at: 1_030 })];
    await render();
    await click(button('View output'));

    const dismissInWindow = [...document.body.querySelectorAll('.job-output button')].find(candidate => candidate.textContent === 'Dismiss') as HTMLButtonElement;
    await click(dismissInWindow);

    expect(dismiss).toHaveBeenCalledWith('job-1');
    expect(document.body.querySelector('.job-output')).toBeNull();
  });

  it('closes the window by itself when the job leaves the list', async () => {
    await render();
    await click(button('View output'));
    expect(document.body.querySelector('.job-output')).not.toBeNull();

    jobs = [];
    await render();

    expect(document.body.querySelector('.job-output')).toBeNull();
  });
});
