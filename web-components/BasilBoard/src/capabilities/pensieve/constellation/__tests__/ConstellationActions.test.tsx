import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ConstellationView from '../ConstellationView';
import type { GraphViewNode, GraphViewResult } from '../../pensieveApi';
import * as replyApi from '../../graphEntityReplyApi';
import { resetReplyDrafts } from '../../replyDrafts';

vi.mock('../../graphEntityReplyApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../graphEntityReplyApi')>()),
  fetchEntityReplyContext: vi.fn(),
  sendEntityReply: vi.fn(),
  sendPlainReplies: vi.fn(),
  stageEntityReply: vi.fn(),
  unstageEntityReply: vi.fn(),
  sendStagedReplies: vi.fn(),
}));
vi.mock('../../../../services/bridge', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../../entityDetailsApi', () => ({ fetchEntityDetails: vi.fn().mockResolvedValue(null) }));

function makeNode(id: string, name: string, overrides: Partial<GraphViewNode> = {}): GraphViewNode {
  return {
    id,
    entity_type: 'agent_task',
    display_name: name,
    source_record_id: `root-${id}`,
    summary: '',
    work_state: 'waiting_user',
    waiting_on_user: true,
    owner_session_id: `root-${id}`,
    priority_num: 3,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: 0,
    attributes: {},
    group_keys: ['waiting_user'],
    links: [],
    ...overrides,
  };
}

function makeResult(nodes: GraphViewNode[]): GraphViewResult {
  return {
    spec: { title: 'All Open Work', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true },
    nodes,
    edges: [],
    groups: [],
    stats: { node_count: nodes.length, edge_count: 0, waiting_on_user_count: nodes.length, group_count: 1 },
    coverage_warnings: [],
  };
}

const replyContext = (id: string, name: string): replyApi.EntityReplyContext => ({
  entity_id: id,
  entity_type: 'agent_task',
  display_name: name,
  root_task_id: `root-${id}`,
  agent_task_id: `root-${id}`,
  task_status: 'awaiting_input',
  mode: 'answer',
  max_chars: 2000,
  item: null,
});

describe('Constellation right-click menu and triage', () => {
  beforeEach(() => resetReplyDrafts());
  afterEach(() => vi.clearAllMocks());

  it('opens an action menu with a follow-up box on right-click, keeps it open on Escape, and closes it from the close button, a click outside, or an action', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => replyContext(id, 'Task Alpha'));
    render(<ConstellationView result={makeResult([makeNode('a', 'Task Alpha')])} navigation={{}} onGraphChanged={vi.fn()} />);

    fireEvent.contextMenu(screen.getByRole('button', { name: /Task Alpha/ }), { clientX: 120, clientY: 80 });
    const menu = screen.getByRole('dialog', { name: 'Actions for Task Alpha' });
    expect(within(menu).getByRole('button', { name: 'Inspect' })).toBeTruthy();
    expect(within(menu).getByRole('button', { name: 'Focus here' })).toBeTruthy();
    expect(within(menu).getByRole('button', { name: 'Connect on map' })).toBeTruthy();
    expect(await within(menu).findByLabelText('Reply to Task Alpha')).toBeTruthy();
    expect(replyApi.fetchEntityReplyContext).toHaveBeenCalledWith('a');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Actions for Task Alpha' })).toBeTruthy();

    fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Task Alpha' })).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Actions for Task Alpha' })).toBeNull();

    fireEvent.contextMenu(screen.getByRole('button', { name: /Task Alpha/ }), { clientX: 120, clientY: 80 });
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Actions for Task Alpha' })).toBeNull();

    fireEvent.contextMenu(screen.getByRole('button', { name: /Task Alpha/ }), { clientX: 120, clientY: 80 });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Task Alpha' })).getByRole('button', { name: 'Focus here' }));
    expect(screen.queryByRole('dialog', { name: 'Actions for Task Alpha' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Focus Solar System' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('offers no follow-up box for items that cannot be replied to', () => {
    render(
      <ConstellationView
        result={makeResult([makeNode('t', 'Buy milk', { entity_type: 'todo', waiting_on_user: false })])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('button', { name: /Buy milk/ }), { clientX: 10, clientY: 10 });
    expect(screen.getByRole('dialog', { name: 'Actions for Buy milk' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Reply or follow up' })).toBeNull();
    expect(replyApi.fetchEntityReplyContext).not.toHaveBeenCalled();
  });

  it('steps through the items waiting on the user, skips ones already sent to the agent, and re-centers on each', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => replyContext(id, id === 'a' ? 'Task Alpha' : 'Task Beta'));
    const result = makeResult([
      makeNode('a', 'Task Alpha', { priority_num: 4 }),
      makeNode('b', 'Task Beta', { priority_num: 2 }),
      makeNode('c', 'Task Gamma', { priority_num: 5, pending_agent_action: true }),
    ]);
    render(<ConstellationView result={result} navigation={{}} onGraphChanged={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Triage decisions (2)' }));
    const panel = screen.getByRole('region', { name: 'Triage waiting items' });
    expect(within(panel).getByText('Open decisions: 1 of 2')).toBeTruthy();
    expect(within(panel).getByText('Task Alpha')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Focus Solar System' }).getAttribute('aria-pressed')).toBe('true');
    expect((within(panel).getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(within(panel).getByLabelText('Reply to Task Alpha')).toBeTruthy());

    fireEvent.click(within(panel).getByRole('button', { name: 'Next' }));
    expect(within(panel).getByText('Open decisions: 2 of 2')).toBeTruthy();
    expect(within(panel).getByText('Task Beta')).toBeTruthy();
    expect((within(panel).getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(panel).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('region', { name: 'Triage waiting items' })).toBeNull();
  });

  it('advances to the next item after a reply is sent from triage', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => replyContext(id, id === 'a' ? 'Task Alpha' : 'Task Beta'));
    vi.mocked(replyApi.sendEntityReply).mockResolvedValue({ success: true, delivery: 'answer', agent_task_id: 'root-a', decision: false });
    const result = makeResult([makeNode('a', 'Task Alpha', { priority_num: 4 }), makeNode('b', 'Task Beta', { priority_num: 2 })]);
    render(<ConstellationView result={result} navigation={{}} onGraphChanged={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Triage decisions (2)' }));
    const panel = screen.getByRole('region', { name: 'Triage waiting items' });
    fireEvent.change(await within(panel).findByLabelText('Reply to Task Alpha'), { target: { value: 'Go ahead' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(within(panel).getByText('Open decisions: 2 of 2')).toBeTruthy());
    expect(replyApi.sendEntityReply).toHaveBeenCalledWith('a', { text: 'Go ahead' });
  });

  it('keeps what was typed when moving between items in triage, and sends every draft together from the dock', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => replyContext(id, id === 'a' ? 'Task Alpha' : 'Task Beta'));
    vi.mocked(replyApi.sendPlainReplies).mockResolvedValue({
      success: true,
      sent: [{ root_task_id: 'root-a', delivery: 'answer', agent_task_id: 'root-a', sent_entity_ids: ['a', 'b'] }],
      skipped: [],
    });
    const result = makeResult([makeNode('a', 'Task Alpha', { priority_num: 4 }), makeNode('b', 'Task Beta', { priority_num: 2 })]);
    render(<ConstellationView result={result} navigation={{}} onGraphChanged={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Triage decisions (2)' }));
    const panel = screen.getByRole('region', { name: 'Triage waiting items' });
    fireEvent.change(await within(panel).findByLabelText('Reply to Task Alpha'), { target: { value: 'Go ahead on Alpha' } });
    expect(within(panel).getByText(/Draft kept for this item\. Next keeps it\./)).toBeTruthy();
    expect(within(panel).queryByText('Draft kept until you send it.')).toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: 'Next' }));
    fireEvent.change(await within(panel).findByLabelText('Reply to Task Beta'), { target: { value: 'Hold Beta' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Previous' }));
    expect(((await within(panel).findByLabelText('Reply to Task Alpha')) as HTMLTextAreaElement).value).toBe('Go ahead on Alpha');
    expect(replyApi.sendEntityReply).not.toHaveBeenCalled();

    // Sending opens a review of exactly what would go out; nothing is sent until it is confirmed there.
    fireEvent.click(within(panel).getByRole('button', { name: 'Send 2 drafts' }));
    const review = await screen.findByRole('dialog', { name: 'Review drafts before sending' });
    expect(await within(review).findByText('Go ahead on Alpha')).toBeTruthy();
    expect(within(review).getByText('Hold Beta')).toBeTruthy();
    expect(replyApi.sendPlainReplies).not.toHaveBeenCalled();
    fireEvent.click(await within(review).findByRole('button', { name: 'Send all (2)' }));
    await waitFor(() => expect(replyApi.sendPlainReplies).toHaveBeenCalledTimes(1));
    expect(replyApi.sendEntityReply).not.toHaveBeenCalled();
    expect(replyApi.sendPlainReplies).toHaveBeenCalledWith([
      { entityId: 'a', text: 'Go ahead on Alpha' },
      { entityId: 'b', text: 'Hold Beta' },
    ]);
    expect(await screen.findByText('Sent 2.')).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: /Send \d+ drafts?/ })).toBeNull();
  });

  it('archives a task from its right-click menu, closes the menu, says so, and reloads the map', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => replyContext(id, 'Task Alpha'));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const onGraphChanged = vi.fn();
    try {
      render(
        <ConstellationView
          result={makeResult([makeNode('a', 'Task Alpha', { work_state: 'done', waiting_on_user: false })])}
          navigation={{}}
          onGraphChanged={onGraphChanged}
        />,
      );
      fireEvent.contextMenu(screen.getByRole('button', { name: /Task Alpha/ }), { clientX: 120, clientY: 80 });
      const menu = screen.getByRole('dialog', { name: 'Actions for Task Alpha' });
      fireEvent.click(within(menu).getByRole('button', { name: 'Archive task' }));
      await waitFor(() => expect(onGraphChanged).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/v1\/agent-tasks\/root-a\/archive$/);
      expect(screen.queryByRole('dialog', { name: 'Actions for Task Alpha' })).toBeNull();
      expect(screen.getByText('Archived "Task Alpha".')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('removes a graph-only item from its right-click menu in one click and puts it back from the notice', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ removed: true, restored: true }) });
    vi.stubGlobal('fetch', fetchMock);
    const onGraphChanged = vi.fn();
    try {
      render(
        <ConstellationView
          result={makeResult([makeNode('t', 'Topic X', { entity_type: 'topic', source_record_id: null, owner_session_id: null, work_state: 'open', waiting_on_user: false })])}
          navigation={{}}
          onGraphChanged={onGraphChanged}
        />,
      );
      fireEvent.contextMenu(screen.getByRole('button', { name: /Topic X/ }), { clientX: 120, clientY: 80 });
      const menu = screen.getByRole('dialog', { name: 'Actions for Topic X' });
      fireEvent.click(within(menu).getByRole('button', { name: 'Remove from Pensieve' }));
      await waitFor(() => expect(onGraphChanged).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/v1\/graph\/entities\/t\/remove$/);
      expect(screen.getByText('Removed "Topic X" from Pensieve.')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(onGraphChanged).toHaveBeenCalledTimes(2));
      expect(fetchMock.mock.calls[1][0]).toMatch(/\/api\/v1\/graph\/entities\/t\/restore$/);
      expect(screen.queryByText('Removed "Topic X" from Pensieve.')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('deletes a task from its right-click menu only after the question is answered', async () => {
    vi.mocked(replyApi.fetchEntityReplyContext).mockImplementation(async (id) => replyContext(id, 'Task Alpha'));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const onGraphChanged = vi.fn();
    try {
      render(
        <ConstellationView
          result={makeResult([makeNode('a', 'Task Alpha', { work_state: 'done', waiting_on_user: false })])}
          navigation={{}}
          onGraphChanged={onGraphChanged}
        />,
      );
      fireEvent.contextMenu(screen.getByRole('button', { name: /Task Alpha/ }), { clientX: 120, clientY: 80 });
      const menu = screen.getByRole('dialog', { name: 'Actions for Task Alpha' });
      fireEvent.click(within(menu).getByRole('button', { name: 'Delete task' }));
      expect(fetchMock).not.toHaveBeenCalled();
      fireEvent.click(within(menu).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(onGraphChanged).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/v1\/agent-tasks\/root-a\?cascade=true$/);
      expect(fetchMock.mock.calls[0][1]).toEqual({ method: 'DELETE' });
      expect(screen.getByText('Deleted "Task Alpha".')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers Delete but no Archive in the menu of a To-Do, which is a record kept elsewhere', () => {
    render(
      <ConstellationView
        result={makeResult([makeNode('t', 'Buy milk', { entity_type: 'todo', waiting_on_user: false })])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('button', { name: /Buy milk/ }), { clientX: 10, clientY: 10 });
    const menu = screen.getByRole('dialog', { name: 'Actions for Buy milk' });
    expect(within(menu).queryByRole('button', { name: /Archive/ })).toBeNull();
    expect(within(menu).getByRole('button', { name: /Delete To-Do/ })).toBeTruthy();
  });

  it('shows no Triage button when nothing is waiting on the user', () => {
    render(
      <ConstellationView
        result={makeResult([makeNode('a', 'Task Alpha', { waiting_on_user: false, work_state: 'in_progress' })])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /Triage/ })).toBeNull();
  });
});
