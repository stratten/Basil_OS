// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeBackgroundJob } from '../jobs/backgroundJobTestData';
import type { RunningBackgroundJob } from './quitJobsApi';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const getRunningBackgroundJobs = vi.fn();
const postQuitDecision = vi.fn();
vi.mock('./quitJobsApi', () => ({
  getRunningBackgroundJobs: (...args: unknown[]) => getRunningBackgroundJobs(...args),
  postQuitDecision: (...args: unknown[]) => postQuitDecision(...args),
}));
const setBaseUrl = vi.fn();
vi.mock('../../services/api', () => ({ setBaseUrl: (...args: unknown[]) => setBaseUrl(...args) }));
vi.mock('@shared/theme/webTheme', () => ({ applyHostTheme: vi.fn(), applyHostFonts: vi.fn() }));

// A stand-in for the backend's event socket that the tests drive by hand.
type SocketEvent = { event_type: string; [key: string]: unknown };
const socket = {
  events: new Set<(event: SocketEvent) => void>(),
  connects: new Set<() => void>(),
  states: new Set<(state: string) => void>(),
  connect: vi.fn(),
  disconnect: vi.fn(),
};
vi.mock('../../services/websocket', () => ({
  wsManager: {
    subscribe: (handler: (event: SocketEvent) => void) => { socket.events.add(handler); return () => socket.events.delete(handler); },
    onConnect: (handler: () => void) => { socket.connects.add(handler); return () => socket.connects.delete(handler); },
    subscribeConnectionState: (handler: (state: string) => void) => { socket.states.add(handler); return () => socket.states.delete(handler); },
    connect: (...args: unknown[]) => socket.connect(...args),
    disconnect: () => socket.disconnect(),
  },
}));

import QuitJobsApp from './QuitJobsApp';
import { installQuitJobsBridge, resetQuitJobsBridgeForTests } from './quitJobsBridge';

type HostWindow = { webkit?: unknown; basilQuitJobs?: { init: (config: { port?: number; wsUrl?: string }) => void } };

const WS_URL = 'ws://localhost:8123/ws';

function runningJob(jobId: string, label: string, overrides: Partial<RunningBackgroundJob> = {}): RunningBackgroundJob {
  return { ...makeBackgroundJob({ job_id: jobId, label, command_echo: `run ${jobId}` }), root_task_id: 'root-1', ...overrides };
}

describe('QuitJobsApp', () => {
  let container: HTMLDivElement;
  let root: Root;
  let hostMessages: Array<{ type: string }>;

  beforeEach(() => {
    resetQuitJobsBridgeForTests();
    hostMessages = [];
    getRunningBackgroundJobs.mockReset();
    postQuitDecision.mockReset().mockResolvedValue({ kept_job_ids: [] });
    setBaseUrl.mockReset();
    socket.events.clear();
    socket.connects.clear();
    socket.states.clear();
    socket.connect.mockReset();
    socket.disconnect.mockReset();
    (window as unknown as HostWindow).webkit = { messageHandlers: { agentTaskBridge: { postMessage: (message: { type: string }) => hostMessages.push(message) } } };
    installQuitJobsBridge();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete (window as unknown as HostWindow).webkit;
    delete (window as unknown as HostWindow).basilQuitJobs;
  });

  const render = async () => { await act(async () => { root.render(<QuitJobsApp />); }); };
  const init = async (port = 8123) => { await act(async () => { (window as unknown as HostWindow).basilQuitJobs!.init({ port, wsUrl: WS_URL }); }); };
  const text = () => container.textContent ?? '';
  const button = (name: string) => [...container.querySelectorAll('button')].find(candidate => candidate.textContent === name) as HTMLButtonElement | undefined;
  const checkboxes = () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const click = async (element: HTMLElement | undefined) => { await act(async () => { element!.click(); }); };
  const types = () => hostMessages.map(message => message.type);
  const publish = async (jobs: unknown[], rootTaskId = 'root-1') => {
    await act(async () => { socket.events.forEach(handler => handler({ event_type: 'background_jobs_updated', root_task_id: rootTaskId, jobs })); });
  };
  const loadJobs = async (...jobs: RunningBackgroundJob[]) => {
    getRunningBackgroundJobs.mockResolvedValue({ jobs, kept_max_runtime_seconds: 259200 });
    await render();
    await init();
  };

  it('waits for the host before it asks the backend anything', async () => {
    await render();

    expect(text()).toContain('Checking for running background jobs');
    expect(getRunningBackgroundJobs).not.toHaveBeenCalled();
    expect(socket.connect).not.toHaveBeenCalled();
    expect(hostMessages).toEqual([]);
  });

  it('is drawn in the shared window frame, with the shared header, close control, and dialog buttons', async () => {
    await loadJobs(runningJob('a', 'Build the app'));

    expect(container.querySelector('.basil-webkit-window-frame > .basil-webkit-window-surface')).not.toBeNull();
    const header = container.querySelector('.basil-window-header');
    expect(header?.classList.contains('window-move-host')).toBe(true);
    expect(header?.querySelector('[data-window-move-handle]')).not.toBeNull();
    expect(header?.querySelector('.basil-window-title')?.textContent).toBe('Quit Basil');
    expect(button('Quit Basil')?.className).toBe('basil-modal-button');
    expect(button('Cancel')?.className).toContain('basil-modal-button--quiet');
    expect(container.querySelector('.basil-modal-actions')).not.toBeNull();
  });

  it('backs out from the header close control', async () => {
    await loadJobs(runningJob('a', 'A'));

    await click(container.querySelector<HTMLElement>('button[aria-label="Cancel and keep Basil open"]') ?? undefined);

    expect(postQuitDecision).not.toHaveBeenCalled();
    expect(types()).toEqual(['quitJobsReady', 'quitJobsCanceled']);
  });

  it('backs out when Escape is pressed', async () => {
    await loadJobs(runningJob('a', 'A'));

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });

    expect(types()).toEqual(['quitJobsReady', 'quitJobsCanceled']);
  });

  it('points the API at the host port, answers ready, and lists every running job checked to stop', async () => {
    await loadJobs(runningJob('a', 'Build the app'), runningJob('b', 'Download the model'));

    expect(setBaseUrl).toHaveBeenCalledWith(8123);
    expect(types()).toEqual(['quitJobsReady']);
    expect(text()).toContain('2 background jobs are still running');
    expect(text()).toContain('Build the app');
    expect(text()).toContain('Download the model');
    expect(text()).toContain('up to 72 hours in all');
    expect(checkboxes().map(box => box.checked)).toEqual([true, true]);
    expect(text()).toContain('2 will stop, 0 will keep running');
  });

  it('says it in the singular for one job', async () => {
    getRunningBackgroundJobs.mockResolvedValue({ jobs: [runningJob('a', 'Build the app')], kept_max_runtime_seconds: 3600 });
    await render();

    await init();

    expect(text()).toContain('A background job is still running');
    expect(text()).toContain('up to 1 hour in all');
  });

  it('sends only the unchecked jobs as kept, then lets the quit go ahead', async () => {
    await loadJobs(runningJob('a', 'Build the app'), runningJob('b', 'Download the model'));

    await click(checkboxes()[1]);
    expect(text()).toContain('1 will stop, 1 will keep running');
    await click(button('Quit Basil'));

    expect(postQuitDecision).toHaveBeenCalledWith(['b']);
    expect(types()).toEqual(['quitJobsReady', 'quitJobsResolved']);
  });

  it('keeps nothing when every job is left checked', async () => {
    await loadJobs(runningJob('a', 'Build the app'));

    await click(button('Quit Basil'));

    expect(postQuitDecision).toHaveBeenCalledWith([]);
    expect(types()).toContain('quitJobsResolved');
  });

  it('offers Keep all running and Stop all as shortcuts', async () => {
    await loadJobs(runningJob('a', 'A'), runningJob('b', 'B'));

    await click(button('Keep all running'));
    expect(checkboxes().map(box => box.checked)).toEqual([false, false]);
    expect(text()).toContain('0 will stop, 2 will keep running');

    await click(button('Stop all'));
    expect(checkboxes().map(box => box.checked)).toEqual([true, true]);
  });

  it('backs out without posting any decision', async () => {
    await loadJobs(runningJob('a', 'A'));

    await click(button('Cancel'));

    expect(postQuitDecision).not.toHaveBeenCalled();
    expect(types()).toEqual(['quitJobsReady', 'quitJobsCanceled']);
  });

  it('lets the quit go ahead at once when nothing is running', async () => {
    getRunningBackgroundJobs.mockResolvedValue({ jobs: [], kept_max_runtime_seconds: 259200 });
    await render();

    await init();

    expect(types()).toEqual(['quitJobsReady', 'quitJobsResolved']);
    expect(postQuitDecision).not.toHaveBeenCalled();
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('handles a repeated init from the host without loading twice', async () => {
    getRunningBackgroundJobs.mockResolvedValue({ jobs: [runningJob('a', 'A')], kept_max_runtime_seconds: 259200 });
    await render();

    await init();
    await init();

    expect(getRunningBackgroundJobs).toHaveBeenCalledTimes(1);
    expect(types()).toEqual(['quitJobsReady']);
  });

  it('picks up an init that arrived before the app rendered', async () => {
    getRunningBackgroundJobs.mockResolvedValue({ jobs: [runningJob('a', 'A')], kept_max_runtime_seconds: 259200 });
    await act(async () => { (window as unknown as HostWindow).basilQuitJobs!.init({ port: 9000, wsUrl: WS_URL }); });

    await render();

    expect(setBaseUrl).toHaveBeenCalledWith(9000);
    expect(text()).toContain('A background job is still running');
  });

  it('says the backend could not be reached and offers retry, cancel, and quit-and-stop-all', async () => {
    getRunningBackgroundJobs.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ jobs: [runningJob('a', 'A')], kept_max_runtime_seconds: 259200 });
    await render();
    await init();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('offline');
    expect(text()).toContain('Basil could not check for running jobs');
    expect(socket.connect).not.toHaveBeenCalled();

    await click(button('Try again'));
    expect(text()).toContain('A background job is still running');
  });

  it('quits and stops everything from the failure state without posting a decision', async () => {
    getRunningBackgroundJobs.mockRejectedValue(new Error('offline'));
    await render();
    await init();

    await click(button('Quit and stop all jobs'));

    expect(postQuitDecision).not.toHaveBeenCalled();
    expect(types()).toEqual(['quitJobsReady', 'quitJobsResolved']);
  });

  it('stays open and says so when the decision cannot be saved, and offers quit-and-stop-all', async () => {
    postQuitDecision.mockRejectedValueOnce(new Error('could not save'));
    await loadJobs(runningJob('a', 'A'));

    await click(checkboxes()[0]);
    await click(button('Quit Basil'));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('could not save');
    expect(types()).toEqual(['quitJobsReady']);
    expect(button('Quit Basil')?.disabled).toBe(false);
    expect(checkboxes()[0].disabled).toBe(false);

    await click(button('Quit and stop all jobs'));
    expect(types()).toEqual(['quitJobsReady', 'quitJobsResolved']);
  });

  it('cannot be dismissed while the decision is being saved', async () => {
    postQuitDecision.mockReturnValue(new Promise(() => undefined));
    await loadJobs(runningJob('a', 'A'));

    await click(button('Quit Basil'));

    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Cancel and keep Basil open"]')?.disabled).toBe(true);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(types()).toEqual(['quitJobsReady']);
  });

  it('shows a very long label and command as text, without markup', async () => {
    const long = 'x'.repeat(400);
    await loadJobs({ ...runningJob('a', `<b>${long}</b>`), command_echo: `echo "<i>${long}</i>" & done` });

    const label = container.querySelector('.background-job__label');
    expect(label?.textContent).toBe(`<b>${long}</b>`);
    expect(label?.getAttribute('title')).toBe(`echo "<i>${long}</i>" & done`);
    expect(container.querySelector('.background-job__label b')).toBeNull();
  });

  describe('live updates', () => {
    it('connects to the event socket once the list has loaded, and closes it with the window', async () => {
      await loadJobs(runningJob('a', 'A'));

      expect(socket.connect).toHaveBeenCalledWith(WS_URL);

      act(() => root.unmount());
      expect(socket.disconnect).toHaveBeenCalled();
      root = createRoot(container);
    });

    it('stays off the socket when the host sends no address for it', async () => {
      getRunningBackgroundJobs.mockResolvedValue({ jobs: [runningJob('a', 'A')], kept_max_runtime_seconds: 259200 });
      await render();

      await act(async () => { (window as unknown as HostWindow).basilQuitJobs!.init({ port: 8123 }); });

      expect(text()).toContain('A background job is still running');
      expect(socket.connect).not.toHaveBeenCalled();
    });

    it('shows each job latest output and line count, and follows it as the job prints', async () => {
      await loadJobs(runningJob('a', 'Build the app'));
      expect(container.querySelector('.background-job__output')).toBeNull();

      await publish([{ ...runningJob('a', 'Build the app'), latest_line: 'Compiling 12 files', line_count: 12 }]);
      expect(container.querySelector('.background-job__output-text')?.textContent).toBe('Compiling 12 files');
      expect(container.querySelector('.background-job__output-count')?.textContent).toBe('12 lines');

      await publish([{ ...runningJob('a', 'Build the app'), latest_line: 'Linking', line_count: 13 }]);
      expect(container.querySelector('.background-job__output-text')?.textContent).toBe('Linking');
      expect(container.querySelector('.background-job__output-count')?.textContent).toBe('13 lines');
    });

    it('keeps the person choices while the output changes', async () => {
      await loadJobs(runningJob('a', 'A'), runningJob('b', 'B'));
      await click(checkboxes()[1]);

      await publish([{ ...runningJob('a', 'A'), latest_line: 'one', line_count: 2 }, { ...runningJob('b', 'B'), latest_line: 'two', line_count: 2 }]);

      expect(checkboxes().map(box => box.checked)).toEqual([true, false]);
      expect(text()).toContain('1 will stop, 1 will keep running');
    });

    it('keeps the row of a job that ended, says how it ended, and takes it out of the choice', async () => {
      await loadJobs(runningJob('a', 'Build the app'), runningJob('b', 'Download the model'));
      await click(checkboxes()[1]);

      await publish([
        { ...runningJob('a', 'Build the app'), status: 'exited', exit_code: 0, finished_at: 1_050 },
        { ...runningJob('b', 'Download the model'), status: 'exited', exit_code: 2, finished_at: 1_060 },
      ]);

      expect(text()).toContain('Build the app');
      expect(text()).toContain('Finished');
      expect(text()).toContain('Failed (exit 2)');
      expect(checkboxes()).toHaveLength(0);
      expect(text()).toContain('Every background job has finished');
      expect(text()).toContain('Nothing is left running');
      expect(button('Stop all')).toBeUndefined();

      await click(button('Quit Basil'));
      expect(postQuitDecision).toHaveBeenCalledWith([]);
    });

    it('does not send a kept job that has since ended as kept', async () => {
      await loadJobs(runningJob('a', 'A'), runningJob('b', 'B'));
      await click(checkboxes()[0]);

      await publish([{ ...runningJob('a', 'A'), status: 'exited', exit_code: 0, finished_at: 1_050 }, runningJob('b', 'B')]);
      await click(button('Quit Basil'));

      expect(postQuitDecision).toHaveBeenCalledWith([]);
    });

    it('adds a job that started while the window was open, checked to stop', async () => {
      await loadJobs(runningJob('a', 'A'));

      await publish([runningJob('a', 'A'), runningJob('c', 'Started later')]);

      expect(text()).toContain('2 background jobs are still running');
      expect(text()).toContain('Started later');
      expect(checkboxes().map(box => box.checked)).toEqual([true, true]);
    });

    it('takes away a row the task no longer lists', async () => {
      await loadJobs(runningJob('a', 'A'), runningJob('b', 'B'));

      await publish([runningJob('b', 'B')]);

      expect(text()).toContain('A background job is still running');
      expect(container.querySelector('[data-job-id="a"]')).toBeNull();
    });

    it('ignores the jobs of another task chain', async () => {
      await loadJobs(runningJob('a', 'A'));

      await publish([], 'root-2');

      expect(container.querySelector('[data-job-id="a"]')).not.toBeNull();
    });

    it('ignores events that are not about background jobs', async () => {
      await loadJobs(runningJob('a', 'A'));

      await act(async () => { socket.events.forEach(handler => handler({ event_type: 'agent_task_progress', root_task_id: 'root-1', jobs: [] })); });

      expect(container.querySelector('[data-job-id="a"]')).not.toBeNull();
    });

    it('reads the running jobs again whenever the connection opens', async () => {
      await loadJobs(runningJob('a', 'A'));
      getRunningBackgroundJobs.mockResolvedValue({ jobs: [runningJob('a', 'A', { latest_line: 'caught up', line_count: 9 })], kept_max_runtime_seconds: 259200 });

      await act(async () => { socket.connects.forEach(handler => handler()); });

      expect(getRunningBackgroundJobs).toHaveBeenCalledTimes(2);
      expect(container.querySelector('.background-job__output-text')?.textContent).toBe('caught up');
    });

    it('keeps what is shown when that read fails', async () => {
      await loadJobs(runningJob('a', 'A'));
      getRunningBackgroundJobs.mockRejectedValue(new Error('offline'));

      await act(async () => { socket.connects.forEach(handler => handler()); });

      expect(container.querySelector('[data-job-id="a"]')).not.toBeNull();
      expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    it('says live updates are paused while the connection is down, and stops saying it when it is back', async () => {
      await loadJobs(runningJob('a', 'A'));
      expect(container.querySelector('[role="status"]')).toBeNull();

      await act(async () => { socket.states.forEach(handler => handler('closed')); });
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Live updates are paused');

      await act(async () => { socket.states.forEach(handler => handler('open')); });
      expect(container.querySelector('[role="status"]')).toBeNull();
    });
  });
});
