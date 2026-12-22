import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ReplyDraftsReviewDialog from '../ReplyDraftsReviewDialog';
import { describeDraft, groupDraftRows } from '../draftReview';
import * as replyApi from '../graphEntityReplyApi';
import { getReplyDraft, resetReplyDrafts, setReplyDraft } from '../replyDrafts';

vi.mock('../graphEntityReplyApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../graphEntityReplyApi')>()),
  fetchEntityReplyContext: vi.fn(),
}));

function context(id: string, overrides: Partial<replyApi.EntityReplyContext> = {}): replyApi.EntityReplyContext {
  return {
    entity_id: id,
    entity_type: 'checklist_item',
    display_name: `Item ${id}`,
    root_task_id: 'root-1',
    agent_task_id: 'root-1',
    task_status: 'awaiting_input',
    mode: 'decision',
    max_chars: 50,
    item: {
      id: `row-${id}`,
      title: `Item ${id}`,
      proposal: { prompt: `Approve ${id}?`, input_type: 'choice', options: ['Yes', 'No'], allow_multiple: false, revision: 1, suggested: { selected: ['Yes'], text: '' } },
    },
    ...overrides,
  } as replyApi.EntityReplyContext;
}

describe('describeDraft', () => {
  it('sends the suggestion when a decision draft has only words, and says so', () => {
    const row = describeDraft('a', { text: ' fine ', selected: null, staged: false }, context('a'));
    expect(row).toMatchObject({ isDecision: true, chosen: ['Yes'], chosenIsSuggestion: true, text: 'fine', problem: null, prompt: 'Approve a?' });
  });

  it('sends exactly what was chosen and flags an answer cleared with no words as one that stays a draft', () => {
    expect(describeDraft('a', { text: '', selected: ['No'], staged: false }, context('a'))).toMatchObject({ chosen: ['No'], chosenIsSuggestion: false, problem: null });
    expect(describeDraft('a', { text: '', selected: [], staged: false, cleared: true }, context('a')).problem).toContain('Choose an answer');
  });

  it('reports a decision whose question has gone, an empty note, and text over the limit', () => {
    expect(describeDraft('a', { text: 'x', selected: null, staged: false }, context('a', { item: null })).problem).toContain('no open question');
    expect(describeDraft('n', { text: '  ', selected: null, staged: false }, context('n', { mode: 'note', item: null })).problem).toContain('nothing written');
    expect(describeDraft('n', { text: 'x'.repeat(51), selected: null, staged: false }, context('n', { mode: 'note', item: null })).problem).toContain('50 characters');
  });

  it('describes the delivery of each kind of reply', () => {
    expect(describeDraft('n', { text: 'hi', selected: null, staged: false }, context('n', { mode: 'note', item: null })).delivery).toContain('running agent');
    expect(describeDraft('n', { text: 'hi', selected: null, staged: false }, context('n', { mode: 'paused', item: null })).delivery).toContain('paused');
    expect(describeDraft('a', { text: '', selected: ['Yes'], staged: true }, context('a')).delivery).toContain('together with your other decisions');
  });
});

describe('groupDraftRows', () => {
  it('groups by task in the order tasks first appear', () => {
    const rows = ['a', 'b', 'c'].map((id, index) =>
      describeDraft(id, { text: 'x', selected: null, staged: false }, context(id, { root_task_id: index === 1 ? 'root-2' : 'root-1', mode: 'note', item: null })),
    );
    expect(groupDraftRows(rows).map((group) => [group.rootTaskId, group.rows.map((row) => row.entityId)])).toEqual([
      ['root-1', ['a', 'c']],
      ['root-2', ['b']],
    ]);
  });
});

describe('ReplyDraftsReviewDialog', () => {
  beforeEach(() => resetReplyDrafts());
  afterEach(() => vi.clearAllMocks());

  const labelFor = (id: string) => ({ name: `Item ${id}`, taskTitle: id === 'c' ? 'Other task' : 'Image setup' });

  it('shows what each draft would send, grouped by task, and sends only when confirmed', async () => {
    setReplyDraft('a', { text: 'ship it', selected: ['Yes'], staged: false });
    setReplyDraft('b', { text: '', selected: ['No'], staged: false });
    setReplyDraft('c', { text: 'a note', selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) =>
      id === 'c' ? context(id, { mode: 'note', item: null, root_task_id: 'root-2' }) : context(id),
    );
    const onSend = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<ReplyDraftsReviewDialog labelFor={labelFor} onSend={onSend} onClose={onClose} />);

    const group = await screen.findByRole('region', { name: 'Drafts for Image setup' });
    expect(within(group).getByText('Approve a?')).toBeTruthy();
    expect(within(group).getByText('ship it')).toBeTruthy();
    expect(within(group).getByText('2 decisions go to this task\'s agent as one message.')).toBeTruthy();
    const other = await screen.findByRole('region', { name: 'Drafts for Other task' });
    expect(within(other).getByText('a note')).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Send all (3)' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('shows why a draft that cannot go out will stay a draft, and counts it in the summary', async () => {
    setReplyDraft('a', { text: 'x', selected: null, staged: false });
    setReplyDraft('n', { text: 'too long for the agent', selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => (id === 'n' ? context(id, { mode: 'note', item: null, max_chars: 5 }) : context(id)));
    render(<ReplyDraftsReviewDialog labelFor={labelFor} onSend={vi.fn()} onClose={vi.fn()} />);

    expect(await screen.findByText(/Longer than the 5 characters/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('1 will stay as a draft.');
  });

  it('says when a draft cannot be loaded and keeps the rest reviewable', async () => {
    setReplyDraft('a', { text: 'x', selected: null, staged: false });
    setReplyDraft('gone', { text: 'x', selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => {
      if (id === 'gone') throw new replyApi.EntityReplyApiError(404, 'missing');
      return context(id);
    });
    render(<ReplyDraftsReviewDialog labelFor={labelFor} onSend={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText(/no longer exists/)).toBeTruthy();
    expect(screen.getByText('Approve a?')).toBeTruthy();
  });

  it('removes a draft and shows the empty state when none are left', async () => {
    setReplyDraft('a', { text: 'x', selected: null, staged: false });
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(context('a'));
    render(<ReplyDraftsReviewDialog labelFor={labelFor} onSend={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove draft for Item a' }));
    expect(getReplyDraft('a')).toBeUndefined();
    expect(screen.getByText('There are no drafts to send.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send all (0)' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
