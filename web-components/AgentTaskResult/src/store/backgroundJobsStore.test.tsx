// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WSEvent } from '../types';
import { makeBackgroundJob } from '../components/jobs/backgroundJobTestData';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const getBackgroundJobs = vi.fn();
const stopBackgroundJob = vi.fn();
const dismissBackgroundJob = vi.fn();
vi.mock('../services/api', () => ({ isApiReady: () => true }));
vi.mock('../services/backgroundJobsApi', () => ({
  getBackgroundJobs: (...args: unknown[]) => getBackgroundJobs(...args),
  stopBackgroundJob: (...args: unknown[]) => stopBackgroundJob(...args),
  dismissBackgroundJob: (...args: unknown[]) => dismissBackgroundJob(...args),
}));

const wsHandlers: Array<(event: WSEvent) => void> = [];
const connectHandlers: Array<() => void> = [];
vi.mock('../services/websocket', () => ({
  wsManager: {
    subscribe: (handler: (event: WSEvent) => void) => {
      wsHandlers.push(handler);
      return () => wsHandlers.splice(wsHandlers.indexOf(handler), 1);
    },
    onConnect: (handler: () => void) => {
      connectHandlers.push(handler);
      return () => connectHandlers.splice(connectHandlers.indexOf(handler), 1);
    },
  },
}));

import { backgroundJobsActions, resetBackgroundJobsStoreForTests, useBackgroundJobs } from './backgroundJobsStore';

function Probe({ keyId = 'turn-1' }: { keyId?: string }) {
  const { entry } = useBackgroundJobs(keyId);
  return (
    <div data-testid="probe" data-loaded={String(entry.loaded)}>
      {entry.jobs.map(job => `${job.job_id}:${job.status}`).join('|') || 'none'}
    </div>
  );
}

const snapshot = (jobs: ReturnType<typeof makeBackgroundJob>[], root = 'root-1') => ({ root_task_id: root, jobs });

describe('background jobs store', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetBackgroundJobsStoreForTests();
    getBackgroundJobs.mockReset();
    stopBackgroundJob.mockReset();
    dismissBackgroundJob.mockReset();
    getBackgroundJobs.mockResolvedValue(snapshot([makeBackgroundJob()]));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const probe = () => container.querySelector('[data-testid="probe"]')!;
  const send = async (event: Record<string, unknown>) => {
    await act(async () => {
      wsHandlers.forEach(handler => handler(event as unknown as WSEvent));
    });
  };

  it('loads a chain when something watches it', async () => {
    await act(async () => { root.render(<Probe />); });

    expect(probe().textContent).toBe('job-1:running');
    expect(probe().getAttribute('data-loaded')).toBe('true');
    expect(getBackgroundJobs).toHaveBeenCalledWith('turn-1');
  });

  it('shows an empty chain as loaded and empty, not as not yet loaded', async () => {
    getBackgroundJobs.mockResolvedValue(snapshot([]));

    await act(async () => { root.render(<Probe />); });

    expect(probe().textContent).toBe('none');
    expect(probe().getAttribute('data-loaded')).toBe('true');
  });

  it('replaces the list with the one an event carries, for the chain root a watched later turn belongs to', async () => {
    await act(async () => { root.render(<Probe />); });

    await send({ event_type: 'background_jobs_updated', root_task_id: 'root-1', jobs: [makeBackgroundJob({ status: 'exited', exit_code: 0 })] });

    expect(probe().textContent).toBe('job-1:exited');
  });

  it('ignores an event for another chain, an event with no job list, and other event types', async () => {
    await act(async () => { root.render(<Probe />); });

    await send({ event_type: 'background_jobs_updated', root_task_id: 'someone-else', jobs: [] });
    await send({ event_type: 'background_jobs_updated', root_task_id: 'root-1' });
    await send({ event_type: 'agent_checklist_updated', root_task_id: 'root-1', jobs: [] });

    expect(probe().textContent).toBe('job-1:running');
  });

  it('matches an event to a watched key that is itself the chain root', async () => {
    getBackgroundJobs.mockResolvedValue(snapshot([], 'root-1'));
    await act(async () => { root.render(<Probe keyId="root-1" />); });

    await send({ event_type: 'background_jobs_updated', root_task_id: 'root-1', jobs: [makeBackgroundJob({ job_id: 'job-9' })] });

    expect(probe().textContent).toBe('job-9:running');
  });

  it('does not let a slow fetch overwrite a newer event', async () => {
    let finishFetch: (value: unknown) => void = () => undefined;
    getBackgroundJobs.mockReturnValue(new Promise(resolve => { finishFetch = resolve; }));
    await act(async () => { root.render(<Probe keyId="root-1" />); });

    await send({ event_type: 'background_jobs_updated', root_task_id: 'root-1', jobs: [makeBackgroundJob({ status: 'exited', exit_code: 0 })] });
    await act(async () => { finishFetch(snapshot([makeBackgroundJob()])); });

    expect(probe().textContent).toBe('job-1:exited');
  });

  it('keeps what is shown when a read fails', async () => {
    await act(async () => { root.render(<Probe />); });
    getBackgroundJobs.mockRejectedValue(new Error('offline'));

    await act(async () => { connectHandlers.forEach(handler => handler()); });

    expect(probe().textContent).toBe('job-1:running');
  });

  it('reloads a watched chain when the connection comes back', async () => {
    await act(async () => { root.render(<Probe />); });
    getBackgroundJobs.mockResolvedValue(snapshot([makeBackgroundJob({ job_id: 'job-2' })]));

    await act(async () => { connectHandlers.forEach(handler => handler()); });

    expect(probe().textContent).toBe('job-2:running');
  });

  it('shows the answer to a Stop at once', async () => {
    await act(async () => { root.render(<Probe />); });
    stopBackgroundJob.mockResolvedValue(snapshot([makeBackgroundJob({ status: 'stopped', stop_reason: 'stopped_by_user' })]));

    await act(async () => { await backgroundJobsActions('turn-1').stop('job-1'); });

    expect(stopBackgroundJob).toHaveBeenCalledWith('turn-1', 'job-1');
    expect(probe().textContent).toBe('job-1:stopped');
  });

  it('removes a dismissed job and lets a failed Dismiss reach the caller', async () => {
    await act(async () => { root.render(<Probe />); });
    dismissBackgroundJob.mockResolvedValueOnce(snapshot([]));

    await act(async () => { await backgroundJobsActions('turn-1').dismiss('job-1'); });
    expect(probe().textContent).toBe('none');

    dismissBackgroundJob.mockRejectedValueOnce(new Error('A running background job cannot be dismissed. Stop it first.'));
    await expect(backgroundJobsActions('turn-1').dismiss('job-1')).rejects.toThrow('cannot be dismissed');
  });
});
