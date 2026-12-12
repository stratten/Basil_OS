// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  processAgentTask: vi.fn(),
  seedDurableFollowUpHistory: vi.fn(),
}));

vi.mock('../../services/api', () => ({ processAgentTask: mocks.processAgentTask }));
vi.mock('./agentHydration', () => ({ seedDurableFollowUpHistory: mocks.seedDurableFollowUpHistory }));

import { agentStore } from '../../store/agentStore';
import { submitFollowUpTurn } from './submitFollowUpTurn';

const REAL_ROOT = 'real-root';
const GHOST = 'ghost-card';

function registerRealChain(): void {
  agentStore.registerAgent(REAL_ROOT, 'Update the chat repo model version');
  agentStore.updateStatus(REAL_ROOT, 'completed');
}

function registerGhostThatFollowed(previousTaskId: string): void {
  agentStore.handleWSEvent({
    event_type: 'agent_task_progress',
    agent_task_id: GHOST,
    previous_task_id: previousTaskId,
    step: 'Analyzing request',
    status: 'started',
  });
  agentStore.updateStatus(GHOST, 'failed');
}

function sent(): Record<string, unknown> {
  expect(mocks.processAgentTask).toHaveBeenCalledTimes(1);
  return mocks.processAgentTask.mock.calls[0][0] as Record<string, unknown>;
}

describe('submitFollowUpTurn conversation root', () => {
  beforeEach(() => {
    mocks.processAgentTask.mockReset();
    mocks.processAgentTask.mockResolvedValue({ success: true });
    mocks.seedDurableFollowUpHistory.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const agent of agentStore.getAllAgents()) agentStore.removeAgent(agent.agentTaskId);
    vi.restoreAllMocks();
  });

  it('sends a reply typed on a card that never reached the database to the conversation that card followed', () => {
    registerRealChain();
    registerGhostThatFollowed(REAL_ROOT);

    submitFollowUpTurn({ content: 'Check the database', referencePaths: [], rootId: GHOST, agentTaskId: GHOST });

    expect(sent()).toMatchObject({ agent_task: 'Check the database', root_task_id: REAL_ROOT });
  });

  it('shows the reply on the conversation it followed and drops the empty card', () => {
    registerRealChain();
    registerGhostThatFollowed(REAL_ROOT);

    submitFollowUpTurn({ content: 'Check the database', referencePaths: [], rootId: GHOST, agentTaskId: GHOST });

    expect(agentStore.getAgent(GHOST)).toBeUndefined();
    expect(agentStore.getSelectedAgentId()).toBe(REAL_ROOT);
    expect(agentStore.getAgent(REAL_ROOT)?.status).toBe('processing');
    expect(agentStore.getAgent(REAL_ROOT)?.originalPrompt).toBe('Check the database');
  });

  it('finds the conversation when the card followed a later turn rather than the root', () => {
    registerRealChain();
    agentStore.beginFollowUpTurn('turn-2', REAL_ROOT, undefined, REAL_ROOT);
    registerGhostThatFollowed('turn-2');

    submitFollowUpTurn({ content: 'Check the database', referencePaths: [], rootId: GHOST, agentTaskId: GHOST });

    expect(sent()).toMatchObject({ root_task_id: REAL_ROOT });
    expect(agentStore.getAgent(GHOST)).toBeUndefined();
  });

  it('leaves a card that followed a turn of its own conversation alone', () => {
    registerRealChain();
    agentStore.beginFollowUpTurn('turn-2', REAL_ROOT, undefined, REAL_ROOT);

    submitFollowUpTurn({ content: 'And another thing', referencePaths: [], rootId: REAL_ROOT, agentTaskId: 'turn-2' });

    expect(sent()).toMatchObject({ root_task_id: REAL_ROOT });
    expect(agentStore.getAgent(REAL_ROOT)).toBeDefined();
  });

  it('leaves a card with no earlier turn alone', () => {
    agentStore.registerAgent('standalone', 'A brand new task');
    agentStore.updateStatus('standalone', 'completed');

    submitFollowUpTurn({ content: 'More', referencePaths: [], rootId: 'standalone', agentTaskId: 'standalone' });

    expect(sent()).toMatchObject({ root_task_id: 'standalone' });
    expect(agentStore.getAgent('standalone')).toBeDefined();
  });

  it('keeps the card when the turn it followed is not held by any entry in this window', () => {
    registerGhostThatFollowed('not-open-here');

    submitFollowUpTurn({ content: 'Check the database', referencePaths: [], rootId: GHOST, agentTaskId: GHOST });

    expect(sent()).toMatchObject({ root_task_id: GHOST, previous_task_id: GHOST });
    expect(agentStore.getAgent(GHOST)).toBeDefined();
  });
});
