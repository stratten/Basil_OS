// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskHistoryItem } from '../../types';
import { agentStore } from '../agentStore';

const ROOT = 'root-1';
const TURN_1 = 'turn-1';
const TURN_2 = 'turn-2';
const TURN_3 = 'turn-3';

function historyItem(id: string, text: string): AgentTaskHistoryItem {
  return { id, agentTaskText: text, result: `result of ${text}`, files: [], status: 'completed' } as unknown as AgentTaskHistoryItem;
}

// A chain a window opens from history: the root entry holds the earlier turns and names the latest turn as the one on display, but nothing maps that turn to the root, because only a turn that begins live is mapped.
function openChainFromHistory(): void {
  agentStore.registerAgent(ROOT, 'first prompt');
  agentStore.setAgentTaskHistory(ROOT, [historyItem(TURN_1, 'first'), historyItem(TURN_2, 'second')]);
  agentStore.setCurrentTurnTaskId(ROOT, TURN_3);
  agentStore.updateStatus(ROOT, 'failed');
}

function entryIds(): string[] {
  return agentStore.getAllAgents().map(agent => agent.agentTaskId).sort();
}

describe('events for the turn on display when a chain was opened from history', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const agent of agentStore.getAllAgents()) agentStore.removeAgent(agent.agentTaskId);
    vi.restoreAllMocks();
  });

  it('routes a retry event that names no chain to the chain instead of opening a one-turn entry', () => {
    openChainFromHistory();
    agentStore.resetForRetry(ROOT);

    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: TURN_3, step: 'Processing request', status: 'started' });

    expect(entryIds()).toEqual([ROOT]);
    expect(agentStore.getAgent(ROOT)?.status).toBe('processing');
    expect(agentStore.getAgent(ROOT)?.agentTaskHistory.map(turn => turn.id)).toEqual([TURN_1, TURN_2]);
    expect(agentStore.isFollowUp(TURN_3)).toBe(true);
  });

  it('does not copy the retried turn into the history when a later event names the root', () => {
    openChainFromHistory();
    agentStore.resetForRetry(ROOT);
    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: TURN_3, step: 'Processing request', status: 'started' });

    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: TURN_3, root_task_id: ROOT, previous_task_id: TURN_2, step: 'Analyzing request', status: 'started' });

    expect(entryIds()).toEqual([ROOT]);
    expect(agentStore.getAgent(ROOT)?.agentTaskHistory.map(turn => turn.id)).toEqual([TURN_1, TURN_2]);
    expect(agentStore.getAgent(ROOT)?.previousTaskId).toBe(TURN_2);
    expect(agentStore.getCurrentTurnTaskId(ROOT)).toBe(TURN_3);
  });

  it('keeps routing every later event for that turn to the chain', () => {
    openChainFromHistory();
    agentStore.resetForRetry(ROOT);

    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: TURN_3, step: 'Processing request', status: 'started' });
    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: TURN_3, step: 'Reading the repo', status: 'started' });
    agentStore.handleWSEvent({ event_type: 'agent_task_result', agent_task_id: TURN_3, result: 'Done after the retry', success: true });

    expect(entryIds()).toEqual([ROOT]);
    expect(agentStore.getAgent(ROOT)?.result).toBe('Done after the retry');
    expect(agentStore.getAgent(ROOT)?.status).toBe('completed');
  });

  it('still opens an entry for a task the window does not hold and no chain shows', () => {
    openChainFromHistory();

    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: 'stranger', step: 'Working', status: 'started' });

    expect(entryIds()).toEqual([ROOT, 'stranger']);
    expect(agentStore.isFollowUp('stranger')).toBe(false);
  });

  it('does not route an earlier turn of the chain to it, so a late event for an old turn is never applied as live', () => {
    openChainFromHistory();
    const before = agentStore.getAgent(ROOT)?.status;

    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: TURN_2, step: 'Late step of an old turn', status: 'started' });

    expect(agentStore.isFollowUp(TURN_2)).toBe(false);
    expect(agentStore.getAgent(ROOT)?.status).toBe(before);
    expect(agentStore.getAgent(ROOT)?.agentTaskHistory.map(turn => turn.id)).toEqual([TURN_1, TURN_2]);
  });

  it('still ignores a cancel for a task nothing shows', () => {
    openChainFromHistory();

    agentStore.handleWSEvent({ event_type: 'agent_task_canceled', agent_task_id: 'deleted-task' });

    expect(entryIds()).toEqual([ROOT]);
  });

  it('leaves a chain that is live in this window on its existing mapping', () => {
    agentStore.registerAgent(ROOT, 'first prompt');
    agentStore.updateStatus(ROOT, 'completed');
    agentStore.registerFollowUp(TURN_2, ROOT, ROOT);

    agentStore.handleWSEvent({ event_type: 'agent_task_progress', agent_task_id: TURN_2, step: 'Processing request', status: 'started' });

    expect(entryIds()).toEqual([ROOT]);
    expect(agentStore.getCurrentTurnTaskId(ROOT)).toBe(TURN_2);
  });
});
