import { mkdtempSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
  },
  nativeImage: {
    createFromBuffer: (buffer: Buffer) => ({
      isEmpty: () => buffer.toString() === 'not-an-image',
      toPNG: () => Buffer.from('png'),
    }),
  },
}));

import { AgentTaskHost, riskConfirmationPrompt, taskAutoApproveEndpoint, taskIndependenceEndpoint, writePastedImageDataUrls } from './agentTaskHost';
import type { WindowManager } from '../windows/windowManager';

const dataUrl = (text: string) => `data:image/png;base64,${Buffer.from(text).toString('base64')}`;

describe('agent task host helpers', () => {
  it('encodes the auto-approve route id as a single path segment', () => {
    expect(taskAutoApproveEndpoint(' root/1 ')).toBe('/api/v1/agent-tasks/auto-approve/root%2F1');
    expect(taskAutoApproveEndpoint('  ')).toBeNull();
  });

  it('encodes the independence route id as a single path segment', () => {
    expect(taskIndependenceEndpoint(' root/1 ')).toBe('/api/v1/agent-tasks/independence/root%2F1');
    expect(taskIndependenceEndpoint('  ')).toBeNull();
  });

  it('reads only a well-formed 428 risk confirmation body', () => {
    const body = { detail: { code: 'risk_confirmation_required', title: 'Allow?', message: 'This approves cards.' } };
    expect(riskConfirmationPrompt(428, body)).toEqual({ title: 'Allow?', message: 'This approves cards.' });
    expect(riskConfirmationPrompt(400, body)).toBeNull();
    expect(riskConfirmationPrompt(428, { detail: { code: 'other', title: 'a', message: 'b' } })).toBeNull();
    expect(riskConfirmationPrompt(428, null)).toBeNull();
  });

  it('writes pasted images with the Swift filename convention', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'basil-paste-'));
    const paths = writePastedImageDataUrls([dataUrl('a'), dataUrl('b')], 'task_paste', new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 6)), dir);
    expect(paths.map((p) => path.basename(p))).toEqual([
      'task_paste_20260102_030405_006_1.png',
      'task_paste_20260102_030405_006_2.png',
    ]);
  });

  it('rejects the whole paste before writing anything when one image is invalid or there are too many', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'basil-paste-'));
    expect(() => writePastedImageDataUrls([dataUrl('a'), dataUrl('not-an-image')], 'task_paste', new Date(), dir)).toThrow(
      'The pasted image data is invalid.',
    );
    expect(() => writePastedImageDataUrls(['data:image/png,abc'], 'task_paste', new Date(), dir)).toThrow('The pasted image data is invalid.');
    expect(() => writePastedImageDataUrls(Array(11).fill(dataUrl('a')), 'task_paste', new Date(), dir)).toThrow(
      'Paste at most 10 images at once.',
    );
    expect(readdirSync(dir)).toEqual([]);
  });
});

function fakeWindowManager() {
  const records = new Map<string, { windowId: string; spec: { id: string }; browserWindow: Record<string, unknown> }>();
  const calls: Array<[string, string, unknown[]]> = [];
  const listeners: Array<() => void> = [];
  let seq = 0;
  const manager = {
    onWindowsChanged: (fn: () => void) => listeners.push(fn),
    getRecord: (id: string) => records.get(id),
    getWindowKind: (id: string) => records.get(id)?.spec.id,
    listOpenWindowIds: () => [...records.keys()],
    listEmbeddedViewIds: () => [],
    applyVerb: vi.fn(),
    callWhenReady: (id: string, fn: string, args: unknown[]) => calls.push([id, fn, args]),
    callWindowGlobal: (id: string, fn: string, args: unknown[]) => calls.push([id, fn, args]),
    openOrFocus: (kind: string) => {
      const windowId = kind === 'detachedAgentTaskResult' ? `${kind}:${++seq}` : kind;
      const record = {
        windowId,
        spec: { id: kind },
        browserWindow: { isDestroyed: () => false, isVisible: () => true, getBounds: () => ({ x: 0, y: 0, width: 560, height: 400 }), setBounds: vi.fn() },
      };
      records.set(windowId, record);
      return record;
    },
  };
  return {
    manager: manager as unknown as WindowManager,
    records,
    calls,
    close: (id: string) => {
      records.delete(id);
      for (const fn of listeners) fn();
    },
  };
}

describe('AgentTaskHost detached windows', () => {
  it('opens one window per root, broadcasts the roots, and drops a root when its window closes', () => {
    const wm = fakeWindowManager();
    wm.manager.openOrFocus('agentTaskResult');
    const host = new AgentTaskHost({
      api: {} as never,
      windowManager: wm.manager,
      navigateBoardToOrigin: vi.fn(),
      openMeetingWorkspace: vi.fn(),
      openConversation: vi.fn(),
    });
    host.handleIntent('agentTaskResult', { type: 'openDetachedAgentTask', rootTaskId: 'root-1' });
    host.handleIntent('agentTaskResult', { type: 'openDetachedAgentTask', rootTaskId: 'root-1' });
    expect([...wm.records.keys()].filter((id) => id.startsWith('detached'))).toEqual(['detachedAgentTaskResult:1']);
    expect(host.detachedRootTaskIdFor('detachedAgentTaskResult:1')).toBe('root-1');
    expect(wm.calls.at(-1)).toEqual(['agentTaskResult', 'window.basilAgentTask.onDetachedRootsChanged', [['root-1']]]);

    wm.close('detachedAgentTaskResult:1');
    expect(host.detachedRootTaskIds).toEqual([]);
    expect(wm.calls.at(-1)).toEqual(['agentTaskResult', 'window.basilAgentTask.onDetachedRootsChanged', [[]]]);
  });

  it('records the focused row status the hotkey reads', () => {
    const wm = fakeWindowManager();
    const host = new AgentTaskHost({
      api: {} as never,
      windowManager: wm.manager,
      navigateBoardToOrigin: vi.fn(),
      openMeetingWorkspace: vi.fn(),
      openConversation: vi.fn(),
    });
    host.handleIntent('agentTaskResult', { type: 'agentStatusChanged', agentTaskId: 't1', hasResult: true, supportsFollowUp: true });
    expect(host.getFocusedStatus()).toEqual({
      agentTaskId: 't1',
      isProcessing: false,
      hasResult: true,
      isTerminal: false,
      supportsFollowUp: true,
    });
  });

  it('routes origins like AgentTaskOriginNavigator', () => {
    const wm = fakeWindowManager();
    const navigateBoardToOrigin = vi.fn();
    const openConversation = vi.fn();
    const host = new AgentTaskHost({ api: {} as never, windowManager: wm.manager, navigateBoardToOrigin, openMeetingWorkspace: vi.fn(), openConversation });
    expect(host.openOrigin('todo', 'td1')).toBe(true);
    expect(navigateBoardToOrigin).toHaveBeenCalledWith('todo', 'td1');
    expect(host.openOrigin('conversation', 'c1')).toBe(true);
    expect(openConversation).toHaveBeenCalledWith('c1');
    expect(host.openOrigin('unknown', 'x')).toBe(false);
    expect(host.openOrigin('todo', '')).toBe(false);
  });
});

describe('AgentTaskHost independence level', () => {
  function hostWith(requestRaw: ReturnType<typeof vi.fn>) {
    const wm = fakeWindowManager();
    const host = new AgentTaskHost({
      api: { requestRaw } as never,
      windowManager: wm.manager,
      navigateBoardToOrigin: vi.fn(),
      openMeetingWorkspace: vi.fn(),
      openConversation: vi.fn(),
    });
    return { host, wm };
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('saves the level with a PUT through the host and reports the saved level to the window', async () => {
    const requestRaw = vi.fn().mockResolvedValue({ status: 200, data: { level: 'careful', source: 'chain', default_level: 'balanced' } });
    const { host, wm } = hostWith(requestRaw);

    host.handleIntent('agentTaskResult', { type: 'setTaskIndependence', requestId: 'r1', rootTaskId: 'root-1', level: 'careful' });
    await flush();

    expect(requestRaw).toHaveBeenCalledWith('PUT', '/api/v1/agent-tasks/independence/root-1', { level: 'careful' }, {}, 30_000);
    expect(wm.calls.at(-1)).toEqual([
      'agentTaskResult',
      'window.basilAgentTask.onTaskIndependenceResult',
      [{ requestId: 'r1', rootTaskId: 'root-1', status: 'applied', level: 'careful', source: 'chain', defaultLevel: 'balanced' }],
    ]);
  });

  it('reports a failure when the backend refuses or is unreachable', async () => {
    const refused = hostWith(vi.fn().mockResolvedValue({ status: 403, data: { detail: 'host_credential_required' } }));
    refused.host.handleIntent('agentTaskResult', { type: 'setTaskIndependence', requestId: 'r1', rootTaskId: 'root-1', level: 'careful' });
    await flush();
    expect(refused.wm.calls.at(-1)?.[2]).toEqual([{ requestId: 'r1', rootTaskId: 'root-1', status: 'failed', message: 'The independence setting could not be changed.' }]);

    const down = hostWith(vi.fn().mockRejectedValue(new Error('offline')));
    down.host.handleIntent('agentTaskResult', { type: 'setTaskIndependence', requestId: 'r2', rootTaskId: 'root-1', level: 'careful' });
    await flush();
    expect((down.wm.calls.at(-1)?.[2] as Array<{ status: string }>)[0].status).toBe('failed');
  });

  it('ignores a request with an unknown level or no task id and never calls the backend', async () => {
    const requestRaw = vi.fn();
    const { host } = hostWith(requestRaw);

    host.handleIntent('agentTaskResult', { type: 'setTaskIndependence', requestId: 'r1', rootTaskId: 'root-1', level: 'reckless' });
    host.handleIntent('agentTaskResult', { type: 'setTaskIndependence', requestId: 'r2', rootTaskId: '', level: 'careful' });
    await flush();

    expect(requestRaw).not.toHaveBeenCalled();
  });
});
