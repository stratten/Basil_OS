import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import GraphEntityReplyPanel from '../GraphEntityReplyPanel';
import * as replyApi from '../graphEntityReplyApi';
import { getReplyDraft, resetReplyDrafts } from '../replyDrafts';

vi.mock('../graphEntityReplyApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../graphEntityReplyApi')>()),
  fetchEntityReplyContext: vi.fn(),
  sendEntityReply: vi.fn(),
  stageEntityReply: vi.fn(),
  unstageEntityReply: vi.fn(),
  takeBackEntityReply: vi.fn(),
}));
vi.mock('../../../services/bridge', () => ({ openExternalUrl: vi.fn() }));

const taskContext = (mode: replyApi.EntityReplyMode): replyApi.EntityReplyContext => ({
  entity_id: 'e1',
  entity_type: 'agent_task',
  display_name: 'Vendor follow-up',
  root_task_id: 'root-1',
  agent_task_id: 'root-1',
  task_status: 'processing',
  mode,
  max_chars: 200,
  item: null,
});

const decisionContext: replyApi.EntityReplyContext = {
  ...taskContext('decision'),
  entity_type: 'checklist_item',
  display_name: 'Approve vendor invoice',
  item: {
    id: 'item-1',
    title: 'Approve vendor invoice',
    proposal: {
      prompt: 'Approve invoice?',
      input_type: 'choice',
      options: ['Yes', 'No'],
      allow_multiple: false,
      revision: 3,
      suggested: { selected: ['Yes'], text: '' },
    },
  },
};

describe('GraphEntityReplyPanel', () => {
  beforeEach(() => resetReplyDrafts());
  afterEach(() => vi.clearAllMocks());

  it('sends a trimmed note and reports how it was delivered', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(taskContext('note'));
    vi.mocked(replyApi.sendEntityReply).mockResolvedValue({ success: true, delivery: 'note', agent_task_id: 'root-1', decision: false });
    const onSent = vi.fn();
    render(<GraphEntityReplyPanel entityId="e1" onSent={onSent} />);
    const box = await screen.findByLabelText('Reply to Vendor follow-up');
    expect((screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: '  use Q4 numbers  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(screen.getByText('Note queued for the running agent.')).toBeTruthy());
    expect(replyApi.sendEntityReply).toHaveBeenCalledWith('e1', { text: 'use Q4 numbers' });
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it('starts with the assistant draft so the user edits before sending', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(taskContext('answer'));
    render(<GraphEntityReplyPanel entityId="e1" initialDraft="Yes, approve it." />);
    const box = (await screen.findByLabelText('Reply to Vendor follow-up')) as HTMLTextAreaElement;
    expect(box.value).toBe('Yes, approve it.');
    expect(replyApi.sendEntityReply).not.toHaveBeenCalled();
  });

  it('answers a decision with the suggested option preselected and the proposal revision', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(decisionContext);
    vi.mocked(replyApi.sendEntityReply).mockResolvedValue({ success: true, delivery: 'note', agent_task_id: 'root-1', decision: true });
    render(<GraphEntityReplyPanel entityId="e1" />);
    expect(await screen.findByText('Approve invoice?')).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Yes' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(screen.getByText('Decision sent to the agent.')).toBeTruthy());
    expect(replyApi.sendEntityReply).toHaveBeenCalledWith('e1', { answer: { selected: ['No'], text: '' }, proposalRevision: 3 });
  });

  it('unselects a chosen option when it is clicked again, so nothing is sent until an answer is chosen', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(decisionContext);
    render(<GraphEntityReplyPanel entityId="e1" />);
    await screen.findByText('Approve invoice?');
    const yes = screen.getByRole('radio', { name: 'Yes' }) as HTMLInputElement;
    expect(yes.checked).toBe(true);

    fireEvent.click(yes);
    expect((screen.getByRole('radio', { name: 'Yes' }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('button', { name: 'Send now' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
    expect((screen.getByRole('radio', { name: 'Yes' }) as HTMLInputElement).checked).toBe(true);
  });

  it('refuses over-long text, shows send errors, and still offers a reply for a paused run', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(taskContext('follow_up'));
    vi.mocked(replyApi.sendEntityReply).mockRejectedValue(new replyApi.EntityReplyApiError(409, 'That run is paused.'));
    const { unmount } = render(<GraphEntityReplyPanel entityId="e1" />);
    const box = await screen.findByLabelText('Reply to Vendor follow-up');
    fireEvent.change(box, { target: { value: 'x'.repeat(201) } });
    expect(screen.getByText(/201 of 200 characters/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('That run is paused.')).toBeTruthy();
    unmount();

    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(taskContext('paused'));
    render(<GraphEntityReplyPanel entityId="e2" />);
    expect(await screen.findByText(/This run is paused/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeTruthy();
    expect(screen.getByLabelText('Reply to Vendor follow-up')).toBeTruthy();
  });

  it('lets the user write about an item whose decision is with the agent, and offers to take it back only when no run will read it', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue({ ...taskContext('submitted'), decision_state: 'submitted', can_take_back: false });
    vi.mocked(replyApi.sendEntityReply).mockResolvedValue({ success: true, delivery: 'note', agent_task_id: 'root-1', decision: false });
    const working = render(<GraphEntityReplyPanel entityId="e1" />);
    fireEvent.change(await screen.findByLabelText('Reply to Vendor follow-up'), { target: { value: 'also cc finance' } });
    expect(screen.queryByRole('button', { name: 'Take back decision' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(replyApi.sendEntityReply).toHaveBeenCalledWith('e1', { text: 'also cc finance' }));
    working.unmount();

    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue({ ...taskContext('submitted'), decision_state: 'submitted', can_take_back: true });
    render(<GraphEntityReplyPanel entityId="e2" />);
    expect(await screen.findByText(/no run is going to read it/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take back decision' })).toBeTruthy();
  });

  it('takes a stuck decision back and shows the item as a decision again', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext)
      .mockResolvedValueOnce({ ...decisionContext, mode: 'submitted', decision_state: 'submitted', can_take_back: true })
      .mockResolvedValueOnce({
        ...decisionContext,
        decision_state: 'staged',
        item: { ...decisionContext.item!, decision: { state: 'staged', proposal_revision: 3, answer: { selected: ['No'], text: '' } } },
      });
    vi.mocked(replyApi.takeBackEntityReply).mockResolvedValue();
    render(<GraphEntityReplyPanel entityId="e1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Take back decision' }));

    expect(await screen.findByText('Approve invoice?')).toBeTruthy();
    expect(replyApi.takeBackEntityReply).toHaveBeenCalledWith('e1');
    expect((screen.getByRole('radio', { name: 'No' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('button', { name: 'Take back decision' })).toBeNull();
  });

  it('says so when the agent has already acted on the decision', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue({ ...taskContext('follow_up'), decision_state: 'answered', can_take_back: false });
    render(<GraphEntityReplyPanel entityId="e1" />);
    expect(await screen.findByText('The agent has acted on your decision. Write to it if the item needs more.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take back decision' })).toBeNull();
  });

  it('shows why a take back failed and keeps the item as it was', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue({ ...taskContext('submitted'), decision_state: 'submitted', can_take_back: true });
    vi.mocked(replyApi.takeBackEntityReply).mockRejectedValue(new replyApi.EntityReplyApiError(409, 'A run is working on this item.'));
    render(<GraphEntityReplyPanel entityId="e1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Take back decision' }));
    expect(await screen.findByText('A run is working on this item.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take back decision' })).toBeTruthy();
  });

  it('stages a decision on the item without sending it, and shows that it is staged', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(decisionContext);
    vi.mocked(replyApi.stageEntityReply).mockResolvedValue({ success: true, staged: true });
    const onStaged = vi.fn();
    render(<GraphEntityReplyPanel entityId="e1" onStaged={onStaged} />);
    await screen.findByText('Approve invoice?');
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stage' }));
    expect(await screen.findByText('Staged. It goes out with your other decisions.')).toBeTruthy();
    expect(replyApi.stageEntityReply).toHaveBeenCalledWith('e1', { answer: { selected: ['No'], text: '' }, proposalRevision: 3 });
    expect(replyApi.sendEntityReply).not.toHaveBeenCalled();
    expect(onStaged).toHaveBeenCalledTimes(1);
    expect(getReplyDraft('e1')).toEqual({ text: '', selected: ['No'], staged: true });
    expect(screen.getByRole('button', { name: 'Update staged' })).toBeTruthy();
  });

  it('shows an answer that is already staged, takes it back, and treats an edit as unstaged until staged again', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue({
      ...decisionContext,
      decision_state: 'staged',
      item: { ...decisionContext.item!, decision: { state: 'staged', proposal_revision: 3, answer: { selected: ['No'], text: 'later' } } },
    });
    vi.mocked(replyApi.unstageEntityReply).mockResolvedValue();
    render(<GraphEntityReplyPanel entityId="e1" />);
    await screen.findByText('Approve invoice?');
    expect((screen.getByRole('radio', { name: 'No' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('In your own words (optional)') as HTMLTextAreaElement).value).toBe('later');
    expect(screen.getByText('Staged. It goes out with your other decisions.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('In your own words (optional)'), { target: { value: 'later, after review' } });
    expect(screen.queryByText('Staged. It goes out with your other decisions.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stage' })).toBeTruthy();
  });

  it('unstages a staged answer', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue({
      ...decisionContext,
      decision_state: 'staged',
      item: { ...decisionContext.item!, decision: { state: 'staged', proposal_revision: 3, answer: { selected: ['No'], text: '' } } },
    });
    vi.mocked(replyApi.unstageEntityReply).mockResolvedValue();
    render(<GraphEntityReplyPanel entityId="e1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Unstage' }));
    await waitFor(() => expect(screen.queryByText('Staged. It goes out with your other decisions.')).toBeNull());
    expect(replyApi.unstageEntityReply).toHaveBeenCalledWith('e1');
    expect(screen.getByRole('button', { name: 'Stage' })).toBeTruthy();
  });

  it('keeps what was typed when the panel closes or another item is shown, and clears it once sent', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockResolvedValue(taskContext('note'));
    vi.mocked(replyApi.sendEntityReply).mockResolvedValue({ success: true, delivery: 'note', agent_task_id: 'root-1', decision: false });
    const first = render(<GraphEntityReplyPanel entityId="e1" />);
    fireEvent.change(await screen.findByLabelText('Reply to Vendor follow-up'), { target: { value: 'half a thought' } });
    expect(screen.getByText('Draft kept until you send it.')).toBeTruthy();
    first.unmount();

    render(<GraphEntityReplyPanel entityId="e1" />);
    const box = (await screen.findByLabelText('Reply to Vendor follow-up')) as HTMLTextAreaElement;
    expect(box.value).toBe('half a thought');
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(screen.getByText('Note queued for the running agent.')).toBeTruthy());
    expect(getReplyDraft('e1')).toBeUndefined();
  });

  it('shows why an item could not be loaded', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockRejectedValue(new Error('That item no longer exists.'));
    render(<GraphEntityReplyPanel entityId="gone" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('That item no longer exists.')).toBeTruthy();
  });
});
