import { describe, expect, it } from 'vitest';
import { AgentTaskWindowPresenceReporter, type PresenceSocket, type PresenceWindows } from './agentTaskWindowPresence';

function harness(connected = true) {
  const kinds = new Map<string, string>();
  const tasks = new Map<string, string>();
  const sent: Array<Record<string, unknown>> = [];
  const socket: PresenceSocket & { isConnected: boolean } = {
    isConnected: connected,
    send: (message) => {
      sent.push(message);
    },
  };
  const windows: PresenceWindows = {
    listWindowIds: () => [...kinds.keys()],
    kindOf: (id) => kinds.get(id),
    agentTaskIdOf: (id) => tasks.get(id) ?? '',
  };
  return { reporter: new AgentTaskWindowPresenceReporter(windows, socket), kinds, tasks, sent, socket };
}

const message = (windowId: string, agentTaskId: string, present: boolean) => ({ agent_task_action: 'window_presence', window_id: windowId, agent_task_id: agentTaskId, present });

describe('AgentTaskWindowPresenceReporter', () => {
  it('announces an agent-task window once and ignores other window kinds', () => {
    const { reporter, kinds, sent } = harness();
    kinds.set('settings', 'settings');
    kinds.set('agentTaskResult', 'agentTaskResult');
    reporter.reconcile();
    reporter.reconcile();
    expect(sent).toEqual([message('agentTaskResult', '', true)]);
  });

  it('counts the result page embedded in the Board and a detached window with its task', () => {
    const { reporter, kinds, tasks, sent } = harness();
    kinds.set('agentTaskResult@basilBoard', 'agentTaskResult');
    kinds.set('detachedAgentTaskResult:1', 'detachedAgentTaskResult');
    tasks.set('detachedAgentTaskResult:1', 'ROOT-1');
    reporter.reconcile();
    expect(sent).toEqual([message('agentTaskResult@basilBoard', '', true), message('detachedAgentTaskResult:1', 'ROOT-1', true)]);
  });

  it('announces again when the task a window shows becomes known', () => {
    const { reporter, kinds, tasks, sent } = harness();
    kinds.set('detached', 'detachedAgentTaskResult');
    reporter.reconcile();
    tasks.set('detached', 'ROOT-9');
    reporter.reconcile();
    expect(sent).toEqual([message('detached', '', true), message('detached', 'ROOT-9', true)]);
  });

  it('reports a closed window once', () => {
    const { reporter, kinds, sent } = harness();
    kinds.set('agentTaskResult', 'agentTaskResult');
    reporter.reconcile();
    kinds.delete('agentTaskResult');
    reporter.reconcile();
    reporter.reconcile();
    expect(sent).toEqual([message('agentTaskResult', '', true), message('agentTaskResult', '', false)]);
  });

  it('says nothing while disconnected and announces every open window on connect', () => {
    const { reporter, kinds, sent, socket } = harness(false);
    kinds.set('agentTaskResult', 'agentTaskResult');
    reporter.reconcile();
    expect(sent).toEqual([]);
    socket.isConnected = true;
    reporter.onConnectionChange(true);
    expect(sent).toEqual([message('agentTaskResult', '', true)]);
  });

  it('announces again after a reconnect, because the backend forgets holds with the connection', () => {
    const { reporter, kinds, sent, socket } = harness();
    kinds.set('agentTaskResult', 'agentTaskResult');
    reporter.reconcile();
    socket.isConnected = false;
    reporter.onConnectionChange(false);
    socket.isConnected = true;
    reporter.onConnectionChange(true);
    expect(sent).toEqual([message('agentTaskResult', '', true), message('agentTaskResult', '', true)]);
  });

  it('does not report a window that closed while disconnected once it reconnects', () => {
    const { reporter, kinds, sent, socket } = harness();
    kinds.set('agentTaskResult', 'agentTaskResult');
    reporter.reconcile();
    socket.isConnected = false;
    reporter.onConnectionChange(false);
    kinds.delete('agentTaskResult');
    socket.isConnected = true;
    reporter.onConnectionChange(true);
    expect(sent).toEqual([message('agentTaskResult', '', true)]);
  });
});
