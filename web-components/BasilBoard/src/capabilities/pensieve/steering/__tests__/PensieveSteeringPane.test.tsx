import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PensieveSteeringPane, { type PensieveSteeringPaneProps } from '../PensieveSteeringPane';
import {
  appendDelegationProposal,
  appendNote,
  appendReplyDraft,
  completeTurnReshaped,
  createSteeringTranscript,
  failTurn,
  markTurnHandedOff,
  setHandedOffTaskStatus,
  setTurnProgress,
  startTurn,
} from '../pensieveSteeringTranscript';

vi.mock('../../../../services/bridge', () => ({
  openExternalUrl: vi.fn(),
}));
vi.mock('../../graphEntityReplyApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../graphEntityReplyApi')>()),
  fetchEntityReplyContext: vi.fn().mockResolvedValue({
    entity_id: 'e1',
    entity_type: 'agent_task',
    display_name: 'Vendor follow-up',
    root_task_id: 'root-1',
    agent_task_id: 'root-1',
    task_status: 'awaiting_input',
    mode: 'answer',
    max_chars: 2000,
    item: null,
  }),
  sendEntityReply: vi.fn().mockResolvedValue({ success: true, delivery: 'answer', agent_task_id: 'root-1', decision: false }),
}));

function renderPane(overrides: Partial<PensieveSteeringPaneProps> = {}) {
  const props: PensieveSteeringPaneProps = {
    transcript: createSteeringTranscript(),
    isSubmitting: false,
    savedViewId: null,
    freshness: null,
    refreshing: false,
    onSubmitPrompt: vi.fn(),
    onStartDelegation: vi.fn(),
    onDismissDelegation: vi.fn(),
    onMarkReplyDraft: vi.fn(),
    onStartNewConversation: vi.fn(),
    onTriggerRefresh: vi.fn(),
    onUndoSteering: vi.fn(),
    onSaveSteeredView: vi.fn().mockResolvedValue(undefined),
    onOpenAgentTask: vi.fn(),
    ...overrides,
  };
  render(<PensieveSteeringPane {...props} />);
  return props;
}

describe('PensieveSteeringPane', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('shows the empty state and keeps New conversation disabled until there is history', () => {
    renderPane();
    expect(screen.getByText(/Your directions and what came of them stay here/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'New conversation' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('submits a trimmed prompt with the send button and with Command-Return, then clears the input', () => {
    const props = renderPane();
    const composer = screen.getByLabelText('Ask Basil about or reshape this view') as HTMLTextAreaElement;
    expect((screen.getByRole('button', { name: 'Ask Basil' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(composer, { target: { value: '  focus on Miriam  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Basil' }));
    expect(props.onSubmitPrompt).toHaveBeenCalledWith('focus on Miriam', { confirmBeforeDelegating: true });
    expect(composer.value).toBe('');
    fireEvent.change(composer, { target: { value: 'only open items' } });
    fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
    expect(props.onSubmitPrompt).toHaveBeenLastCalledWith('only open items', { confirmBeforeDelegating: true });
    fireEvent.change(composer, { target: { value: '   ' } });
    fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
    expect(props.onSubmitPrompt).toHaveBeenCalledTimes(2);
  });

  it('remembers turning off Ask before starting agents and sends the choice with the prompt', () => {
    const props = renderPane();
    const toggle = screen.getByRole('checkbox', { name: 'Ask before starting agents' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(localStorage.getItem('basil.pensieve.askBeforeDelegating')).toBe('0');
    fireEvent.change(screen.getByLabelText('Ask Basil about or reshape this view'), { target: { value: 'email the team' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Basil' }));
    expect(props.onSubmitPrompt).toHaveBeenCalledWith('email the team', { confirmBeforeDelegating: false });
  });

  it('uses the shared send button and keeps the Ask before starting agents choice where the typing hint used to be', () => {
    renderPane();
    const send = screen.getByRole('button', { name: 'Ask Basil' });
    expect(send.querySelector('svg path')?.getAttribute('d')).toContain('M14.7 1.3');
    expect(screen.getByLabelText('Command-Return sends').textContent).toBe('⌘↩');
    expect(screen.queryByText(/Return for new line/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Ask before starting agents' })).toBeTruthy();
  });

  it('shows a delegation proposal with Start and Not now, and a settled label afterwards', () => {
    const transcript = appendDelegationProposal(createSteeringTranscript(), 'p1', 't1', 'Email the owners of the stale items.', 'Needs an agent to send email.');
    const props = renderPane({ transcript });
    expect(screen.getByText('Email the owners of the stale items.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(props.onStartDelegation).toHaveBeenCalledWith('p1');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(props.onDismissDelegation).toHaveBeenCalledWith('p1');
  });

  it('shows an assistant draft in an editable reply card that is only sent when the user sends it', async () => {
    const transcript = appendReplyDraft(createSteeringTranscript(), 'd1', 't1', {
      entityId: 'e1',
      entityType: 'agent_task',
      displayName: 'Vendor follow-up',
      draftText: 'Yes, approve it.',
      summary: 'Approves the invoice.',
    });
    const props = renderPane({ transcript });
    const box = (await screen.findByLabelText('Reply to Vendor follow-up')) as HTMLTextAreaElement;
    expect(box.value).toBe('Yes, approve it.');
    expect(screen.getByText('Basil drafted a reply')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'Yes, approve it, net 30.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(props.onMarkReplyDraft).toHaveBeenCalledWith('d1', 'sent'));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss draft' }));
    expect(props.onMarkReplyDraft).toHaveBeenCalledWith('d1', 'dismissed');
  });

  it('shows live progress on the working turn and locks the composer while Basil works', () => {
    const transcript = setTurnProgress(startTurn(createSteeringTranscript(), 't1', 'focus on Miriam'), 't1', 'Querying work ledger...');
    renderPane({ transcript, isSubmitting: true });
    expect(screen.getByText('focus on Miriam')).toBeTruthy();
    expect(screen.getAllByText('Querying work ledger...').length).toBe(2);
    expect((screen.getByLabelText('Ask Basil about or reshape this view') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'New conversation' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Undo and Save as view only on the turn whose reshaped view is applied', async () => {
    let transcript = completeTurnReshaped(startTurn(createSteeringTranscript(), 't1', 'focus on Miriam'), 't1', 'Focused on **Miriam**.');
    transcript = completeTurnReshaped(startTurn(transcript, 't2', 'only open items'), 't2', 'Filtered to open items.');
    const props = renderPane({ transcript });
    expect(screen.getAllByText('View updated')).toHaveLength(2);
    expect(screen.getByText('Miriam').tagName).toBe('STRONG');
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(props.onUndoSteering).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Save as view' }));
    const nameInput = screen.getByLabelText('New saved view name');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(nameInput, { target: { value: '  Open work  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(props.onSaveSteeredView).toHaveBeenCalledWith('Open work'));
    await waitFor(() => expect(screen.queryByLabelText('New saved view name')).toBeNull());
  });

  it('labels each handed-off agent status and opens the agent task', () => {
    let transcript = createSteeringTranscript();
    transcript = markTurnHandedOff(startTurn(transcript, 'a1', 'waiting work'), 'a1', 'a1');
    transcript = setHandedOffTaskStatus(transcript, 'a1', 'awaiting_input');
    transcript = markTurnHandedOff(startTurn(transcript, 'a2', 'failing work'), 'a2', 'a2');
    transcript = setHandedOffTaskStatus(transcript, 'a2', 'failed', 'The mail account is offline.');
    transcript = markTurnHandedOff(startTurn(transcript, 'a3', 'canceled work'), 'a3', 'a3');
    transcript = setHandedOffTaskStatus(transcript, 'a3', 'canceled');
    const props = renderPane({ transcript });
    expect(screen.getAllByText('Handed to agent')).toHaveLength(3);
    expect(screen.getByText('Waiting on you')).toBeTruthy();
    expect(screen.getByText('Agent failed')).toBeTruthy();
    expect(screen.getByText('Agent canceled')).toBeTruthy();
    expect(screen.getByText('The mail account is offline.')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open task' })[1]);
    expect(props.onOpenAgentTask).toHaveBeenCalledWith('a2');
  });

  it('shows a failed turn and notes with their optional task link', () => {
    let transcript = failTurn(startTurn(createSteeringTranscript(), 't1', 'broken request'), 't1', 'Could not process request.');
    transcript = appendNote(transcript, 'n1', 'Refreshing Salesforce data...', 'task-refresh');
    transcript = appendNote(transcript, 'n2', 'Deleted saved view "Old".');
    const props = renderPane({ transcript });
    expect(screen.getByText('Could not complete')).toBeTruthy();
    expect(screen.getByText('Could not process request.')).toBeTruthy();
    expect(screen.getByText('Deleted saved view "Old".')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Open task' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
    expect(props.onOpenAgentTask).toHaveBeenCalledWith('task-refresh');
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(props.onStartNewConversation).toHaveBeenCalledTimes(1);
  });

  it('collapses to a rail without the composer and expands again', () => {
    renderPane();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Pensieve assistant' }));
    expect(screen.queryByLabelText('Ask Basil about or reshape this view')).toBeNull();
    expect(screen.queryByRole('separator', { name: 'Resize Pensieve assistant' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Pensieve assistant' }));
    expect(screen.getByLabelText('Ask Basil about or reshape this view')).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Resize Pensieve assistant' })).toBeTruthy();
  });

  it('shows the local sweep offer and remembers its dismissal per view', () => {
    const freshness = {
      tier: 'local_derived' as const,
      external_node_count: 0,
      oldest_synced_at: null,
      newest_synced_at: null,
      last_refreshed_at: '2026-12-10T00:00:00Z',
      stale_after_hours: 24,
      stale_count: 0,
      age_hours: 4,
      is_stale: false,
      newer_local_changes_count: 1,
      needs_sweep_offer: true,
      refresh_recipe_available: true,
    };
    const props = renderPane({ savedViewId: 'saved-1', freshness });
    expect(screen.getByText(/newer local change may not be included yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run sweep' }));
    expect(props.onTriggerRefresh).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/newer local change may not be included yet/)).toBeNull();
    expect(localStorage.getItem('basil.pensieve.freshnessDismissed:saved-1:local:2026-12-10T00:00:00Z:1')).toBe('1');
  });
});
