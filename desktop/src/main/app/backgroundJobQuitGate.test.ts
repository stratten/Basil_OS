import { describe, expect, it, vi } from 'vitest';
import { BackgroundJobQuitGate } from './backgroundJobQuitGate';
import { HostFirstInit } from '../bridge/hostFirstInit';

function makeGate(responses: { stopOnQuit?: boolean; jobs?: unknown[] | Error }) {
  let windowsChanged: () => void = () => {};
  let open = false;
  const windowManager = {
    onPageLoaded: vi.fn(),
    onWindowsChanged: vi.fn((listener: () => void) => {
      windowsChanged = listener;
    }),
    getRecord: vi.fn(() => (open ? { windowId: 'backgroundJobQuit' } : undefined)),
    openOrFocus: vi.fn(() => {
      open = true;
    }),
    applyVerb: vi.fn((_id: string, verb: string) => {
      if (verb === 'close') {
        open = false;
        windowsChanged();
      }
    }),
  };
  const api = {
    getJson: vi.fn(async (path: string) => {
      if (path === '/settings/agent-task') return { settings: { stop_background_jobs_on_quit: responses.stopOnQuit ?? false } };
      if (responses.jobs instanceof Error) throw responses.jobs;
      return { jobs: responses.jobs ?? [] };
    }),
  };
  const gate = new BackgroundJobQuitGate({
    api: api as never,
    windowManager: windowManager as never,
    hostFirst: new HostFirstInit({ deliver: async () => true }),
    getInitConfig: () => ({ port: 8000, wsUrl: 'ws://127.0.0.1:8000/ws', theme: {}, fonts: {} }),
  });
  return { gate, windowManager, api, closeWindow: () => windowManager.applyVerb('backgroundJobQuit', 'close') };
}

describe('BackgroundJobQuitGate', () => {
  it('quits at once when no background jobs are running', async () => {
    const { gate, windowManager } = makeGate({ jobs: [] });
    await expect(gate.resolve()).resolves.toBe(true);
    expect(windowManager.openOrFocus).not.toHaveBeenCalled();
  });

  it('quits at once when Settings says to always stop background jobs', async () => {
    const { gate, api } = makeGate({ stopOnQuit: true, jobs: [{ id: 'a' }] });
    await expect(gate.resolve()).resolves.toBe(true);
    expect(api.getJson).not.toHaveBeenCalledWith('/api/v1/agent-tasks/background-jobs/running', 3000);
  });

  it('quits at once when the running-jobs request fails', async () => {
    const { gate } = makeGate({ jobs: new Error('offline') });
    await expect(gate.resolve()).resolves.toBe(true);
  });

  it('asks, then quits on quitJobsResolved and does not ask again', async () => {
    const { gate, windowManager } = makeGate({ jobs: [{ id: 'a' }] });
    const pending = gate.resolve();
    await vi.waitFor(() => expect(windowManager.openOrFocus).toHaveBeenCalledWith('backgroundJobQuit'));
    expect(gate.handleIntent('backgroundJobQuit', { type: 'quitJobsResolved' })).toBe(true);
    await expect(pending).resolves.toBe(true);
    await expect(gate.resolve()).resolves.toBe(true);
    expect(windowManager.openOrFocus).toHaveBeenCalledTimes(1);
  });

  it('stays open on quitJobsCanceled and asks again next time', async () => {
    const { gate, windowManager } = makeGate({ jobs: [{ id: 'a' }] });
    const pending = gate.resolve();
    await vi.waitFor(() => expect(windowManager.openOrFocus).toHaveBeenCalled());
    gate.handleIntent('backgroundJobQuit', { type: 'quitJobsCanceled' });
    await expect(pending).resolves.toBe(false);
    void gate.resolve();
    await vi.waitFor(() => expect(windowManager.openOrFocus).toHaveBeenCalledTimes(2));
  });

  it('treats closing the window without a choice as canceling', async () => {
    const { gate, windowManager, closeWindow } = makeGate({ jobs: [{ id: 'a' }] });
    const pending = gate.resolve();
    await vi.waitFor(() => expect(windowManager.openOrFocus).toHaveBeenCalled());
    closeWindow();
    await expect(pending).resolves.toBe(false);
  });

  it('ignores messages from other windows', () => {
    const { gate } = makeGate({});
    expect(gate.handleIntent('agentTaskResult', { type: 'quitJobsResolved' })).toBe(false);
  });
});
