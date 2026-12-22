import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as replyApi from '../graphEntityReplyApi';
import { describeDraftSend, sendReplyDrafts } from '../sendReplyDrafts';
import { getReplyDraft, resetReplyDrafts, setReplyDraft } from '../replyDrafts';

vi.mock('../graphEntityReplyApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../graphEntityReplyApi')>()),
  fetchEntityReplyContext: vi.fn(),
  sendEntityReply: vi.fn(),
  sendPlainReplies: vi.fn(),
  stageEntityReply: vi.fn(),
  sendStagedReplies: vi.fn(),
}));

function context(id: string, mode: replyApi.EntityReplyMode, revision = 2): replyApi.EntityReplyContext {
  return {
    entity_id: id,
    entity_type: mode === 'decision' ? 'checklist_item' : 'agent_task',
    display_name: id,
    root_task_id: 'root',
    agent_task_id: 'root',
    task_status: 'processing',
    mode,
    max_chars: 2000,
    item: mode === 'decision'
      ? { id, title: id, proposal: { prompt: 'Approve?', input_type: 'choice', options: ['Yes', 'No'], allow_multiple: false, revision, suggested: { selected: ['Yes'], text: '' } } }
      : null,
  };
}

describe('sendReplyDrafts', () => {
  beforeEach(() => resetReplyDrafts());
  afterEach(() => vi.clearAllMocks());

  it('stages the unstaged decisions, releases them together, and sends plain replies together in one request', async () => {
    setReplyDraft('d1', { text: '', selected: ['No'], staged: false });
    setReplyDraft('d2', { text: 'after review', selected: null, staged: false });
    setReplyDraft('d3', { text: '', selected: ['Yes'], staged: true });
    setReplyDraft('n1', { text: ' keep going ', selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => context(id, id.startsWith('d') ? 'decision' : 'note'));
    vi.mocked(replyApi.stageEntityReply).mockResolvedValue({ success: true, staged: true });
    vi.mocked(replyApi.sendPlainReplies).mockResolvedValue({
      success: true,
      sent: [{ root_task_id: 'root', delivery: 'note', agent_task_id: 'root', sent_entity_ids: ['n1'] }],
      skipped: [],
    });
    vi.mocked(replyApi.sendStagedReplies).mockResolvedValue({
      success: true,
      sent: [{ root_task_id: 'root', delivery: 'note', agent_task_id: 'root', sent_entity_ids: ['d1', 'd2', 'd3'] }],
      skipped: [],
    });

    const summary = await sendReplyDrafts(['d1', 'd2', 'd3', 'n1']);

    expect(replyApi.stageEntityReply).toHaveBeenCalledTimes(2);
    expect(replyApi.stageEntityReply).toHaveBeenCalledWith('d1', { answer: { selected: ['No'], text: '' }, proposalRevision: 2 });
    expect(replyApi.stageEntityReply).toHaveBeenCalledWith('d2', { answer: { selected: ['Yes'], text: 'after review' }, proposalRevision: 2 });
    expect(replyApi.sendEntityReply).not.toHaveBeenCalled();
    expect(replyApi.sendPlainReplies).toHaveBeenCalledTimes(1);
    expect(replyApi.sendPlainReplies).toHaveBeenCalledWith([{ entityId: 'n1', text: 'keep going' }]);
    expect(replyApi.sendStagedReplies).toHaveBeenCalledTimes(1);
    expect(replyApi.sendStagedReplies).toHaveBeenCalledWith(['d1', 'd2', 'd3']);
    expect(summary).toEqual({ sent: 4, failed: [] });
    for (const id of ['d1', 'd2', 'd3', 'n1']) expect(getReplyDraft(id)).toBeUndefined();
    expect(describeDraftSend(summary)).toBe('Sent 4.');
  });

  it('leaves anything that could not go out as a draft and says why', async () => {
    setReplyDraft('later', { text: 'hello', selected: null, staged: false });
    setReplyDraft('gone', { text: 'hi', selected: null, staged: false });
    setReplyDraft('over', { text: '', selected: ['Yes'], staged: true });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => {
      if (id === 'gone') throw new replyApi.EntityReplyApiError(404, 'That item no longer exists.');
      return context(id, id === 'later' ? 'paused' : 'decision');
    });
    vi.mocked(replyApi.sendStagedReplies).mockResolvedValue({
      success: true,
      sent: [],
      skipped: [{ entity_id: 'over', reason: 'over_budget' }],
    });
    vi.mocked(replyApi.sendPlainReplies).mockResolvedValue({
      success: true,
      sent: [],
      skipped: [{ entity_id: 'later', reason: 'over_budget' }],
    });

    const summary = await sendReplyDrafts(['later', 'gone', 'over']);

    expect(summary.sent).toBe(0);
    expect(summary.failed.map((entry) => entry.entityId).sort()).toEqual(['gone', 'later', 'over']);
    expect(summary.failed.find((entry) => entry.entityId === 'over')?.reason).toContain('stays staged');
    expect(summary.failed.find((entry) => entry.entityId === 'later')?.reason).toContain('stays a draft');
    expect(getReplyDraft('gone')).toBeUndefined();
    expect(getReplyDraft('later')).toBeDefined();
    expect(getReplyDraft('over')).toBeDefined();
    expect(describeDraftSend(summary)).toContain('3 items stayed as drafts');
  });

  it('sends words about an item whose run is paused or whose decision is already with the agent', async () => {
    setReplyDraft('paused', { text: 'carry on', selected: null, staged: false });
    setReplyDraft('submitted', { text: 'also cc finance', selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => context(id, id === 'paused' ? 'paused' : 'submitted'));
    vi.mocked(replyApi.sendPlainReplies).mockResolvedValue({
      success: true,
      sent: [{ root_task_id: 'root', delivery: 'follow_up', agent_task_id: 'next', sent_entity_ids: ['paused', 'submitted'] }],
      skipped: [],
    });

    const summary = await sendReplyDrafts(['paused', 'submitted']);

    expect(replyApi.sendPlainReplies).toHaveBeenCalledWith([
      { entityId: 'paused', text: 'carry on' },
      { entityId: 'submitted', text: 'also cc finance' },
    ]);
    expect(summary).toEqual({ sent: 2, failed: [] });
    expect(getReplyDraft('paused')).toBeUndefined();
  });

  it('reports a failed batch against every item in it and keeps their drafts', async () => {
    setReplyDraft('d1', { text: '', selected: ['Yes'], staged: true });
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(context('d1', 'decision'));
    vi.mocked(replyApi.sendStagedReplies).mockRejectedValue(new replyApi.EntityReplyApiError(503, 'Agent task submission service not available.'));
    const summary = await sendReplyDrafts(['d1']);
    expect(summary.failed).toEqual([{ entityId: 'd1', reason: 'Agent task submission service not available.' }]);
    expect(getReplyDraft('d1')).toBeDefined();
  });

  it('sends twenty-five unstructured items as one request, not twenty-five', async () => {
    const ids = Array.from({ length: 25 }, (_, index) => `item-${index}`);
    for (const id of ids) setReplyDraft(id, { text: `Reply ${id}`, selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => ({ ...context(id, 'follow_up'), entity_type: 'checklist_item' }));
    vi.mocked(replyApi.sendPlainReplies).mockResolvedValue({
      success: true,
      sent: [{ root_task_id: 'root', delivery: 'follow_up', agent_task_id: 'turn-2', sent_entity_ids: ids }],
      skipped: [],
    });

    const summary = await sendReplyDrafts(ids);

    expect(replyApi.sendEntityReply).not.toHaveBeenCalled();
    expect(replyApi.sendPlainReplies).toHaveBeenCalledTimes(1);
    expect(vi.mocked(replyApi.sendPlainReplies).mock.calls[0][0]).toHaveLength(25);
    expect(summary).toEqual({ sent: 25, failed: [] });
    for (const id of ids) expect(getReplyDraft(id)).toBeUndefined();
  });

  it('keeps the drafts of plain replies that did not fit or failed, and says why', async () => {
    setReplyDraft('a', { text: 'A', selected: null, staged: false });
    setReplyDraft('b', { text: 'B', selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => context(id, 'follow_up'));
    vi.mocked(replyApi.sendPlainReplies).mockResolvedValue({
      success: true,
      sent: [{ root_task_id: 'root', delivery: 'follow_up', agent_task_id: 'turn-2', sent_entity_ids: ['a'] }],
      skipped: [{ entity_id: 'b', reason: 'over_budget' }],
    });
    const summary = await sendReplyDrafts(['a', 'b']);
    expect(summary.sent).toBe(1);
    expect(summary.failed).toEqual([{ entityId: 'b', reason: 'It did not fit in the same message. It stays a draft for the next send.' }]);
    expect(getReplyDraft('a')).toBeUndefined();
    expect(getReplyDraft('b')).toBeDefined();

    vi.mocked(replyApi.sendPlainReplies).mockRejectedValue(new replyApi.EntityReplyApiError(503, 'Agent task submission service not available.'));
    const failedBatch = await sendReplyDrafts(['b']);
    expect(failedBatch.failed).toEqual([{ entityId: 'b', reason: 'Agent task submission service not available.' }]);
    expect(getReplyDraft('b')).toBeDefined();
  });
});
