import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskDetail, AgentTaskFollowUp, WSEvent } from '../../types';
import * as api from '../../services/api';
import { agentStore } from '../../store/agentStore';
import { buildHistoryItems } from '../../components/sidebar/sidebarItemBuilders';
import { chainAboutToOpenForBackgroundRun, seedChainOpenedByBackgroundRun } from './seedBackgroundRunChain';

const ROOT = 'chain-root';
const RUN = 'scheduled-check';

const originEvent = (originType: string, rootId: string | null = ROOT): WSEvent => ({
  event_type: 'agent_task_origin',
  agent_task_id: RUN,
  root_task_id: rootId ?? undefined,
  origin_type: originType,
  origin_id: 'follow-up-1',
} as WSEvent);

function followUp(id: string, prompt: string): AgentTaskFollowUp {
  return {
    id,
    original_prompt: prompt,
    timestamp: '2026-12-10T16:00:00.000Z',
    status: 'completed',
    result_message: `answer to ${prompt}`,
    files: [],
    reference_paths: [],
  } as unknown as AgentTaskFollowUp;
}

function chainDetail(): AgentTaskDetail {
  return {
    id: ROOT,
    original_prompt: 'Weekly ground care status',
    transcribed_prompt: 'Weekly ground care status',
    title: 'Ground Care Weekly Status',
    timestamp: '2026-12-01T14:00:00.000Z',
    status: 'completed',
    result_message: 'root done',
    files: [],
    reference_paths: [],
    follow_ups: [followUp('t1', 'Consolidate the weekly numbers')],
  } as unknown as AgentTaskDetail;
}

function sidebarRows() {
  const noop = vi.fn();
  return buildHistoryItems({
    allAgents: agentStore.getAllAgents(),
    history: [{ id: ROOT, title: 'Ground Care Weekly Status', original_prompt: 'Weekly ground care status', status: 'completed', timestamp: '2026-12-01T14:00:00.000Z', file_count: 0, follow_up_count: 1 } as never],
    activeIds: new Set(),
    detachedRoots: new Set(),
    selectAgent: noop,
    handleSelectHistoryId: noop,
    requestDeleteId: noop,
    detachAgentTask: noop,
    cancelAgentTask: noop,
    getAgentRootTaskId: () => undefined,
    openContextMenuForId: noop,
  });
}

describe('a run Basil starts on a chain this window does not hold', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    agentStore.removeAgent(ROOT);
    agentStore.removeAgent(RUN);
  });

  it('names the chain only for a background run on a chain the window does not hold', () => {
    expect(chainAboutToOpenForBackgroundRun(originEvent('scheduled_follow_up'))).toBe(ROOT);
    expect(chainAboutToOpenForBackgroundRun(originEvent('agent_follow_up'))).toBe(ROOT);
    expect(chainAboutToOpenForBackgroundRun(originEvent('scheduled_follow_up', null))).toBeUndefined();
    expect(chainAboutToOpenForBackgroundRun(originEvent('scheduled_follow_up', RUN))).toBeUndefined();
    expect(chainAboutToOpenForBackgroundRun(originEvent('conversation'))).toBeUndefined();
    expect(chainAboutToOpenForBackgroundRun({ event_type: 'agent_progress_update', agent_task_id: RUN, root_task_id: ROOT } as WSEvent)).toBeUndefined();

    agentStore.registerAgent(ROOT);
    expect(chainAboutToOpenForBackgroundRun(originEvent('scheduled_follow_up'))).toBeUndefined();
  });

  it('keeps the chain\'s title and earlier turns in the sidebar instead of the scheduled run\'s prompt', async () => {
    vi.spyOn(api, 'getAgentTaskDetail').mockResolvedValue(chainDetail());
    const selectedBefore = agentStore.getSelectedAgentId();

    const root = chainAboutToOpenForBackgroundRun(originEvent('scheduled_follow_up'));
    agentStore.handleWSEvent(originEvent('scheduled_follow_up'));
    agentStore.updateAgentTaskText(ROOT, 'Scheduled follow-up check that you requested in an earlier turn of this task.');
    expect(sidebarRows()[0].title).toMatch(/^Scheduled follow-up check/);

    await seedChainOpenedByBackgroundRun(root!, RUN);

    const [row] = sidebarRows();
    expect(row.title).toBe('Ground Care Weekly Status');
    expect(row.followUpCount).toBe(2);
    expect(agentStore.getAgent(ROOT)?.agentTaskHistory.map(turn => turn.agentTaskText)).toEqual(['Weekly ground care status', 'Consolidate the weekly numbers']);
    expect(agentStore.getAgent(ROOT)?.status).toBe('processing');
    expect(agentStore.getSelectedAgentId()).toBe(selectedBefore);
  });

  it('leaves the entry as it was when the chain cannot be read', async () => {
    vi.spyOn(api, 'getAgentTaskDetail').mockRejectedValue(new Error('offline'));

    agentStore.handleWSEvent(originEvent('scheduled_follow_up'));

    await expect(seedChainOpenedByBackgroundRun(ROOT, RUN)).resolves.toBeUndefined();
    expect(agentStore.getAgent(ROOT)?.agentTaskHistory).toEqual([]);
    expect(agentStore.getAgent(ROOT)?.taskTitle).toBeUndefined();
  });
});
