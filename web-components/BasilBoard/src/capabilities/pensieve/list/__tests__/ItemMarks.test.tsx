import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GroupMark, LinkItemMark, ListItemMark, RuleDot, entityTypeKeySet } from '../ItemMarks';
import ItemStateTags from '../ItemStateTags';
import { makeLink, makeNode } from './listFixtures';

describe('ListItemMark', () => {
  it('shows the running ring for a running task', () => {
    render(<ListItemMark node={makeNode({ entity_type: 'agent_task', work_state: 'in_progress', waiting_on_user: false, decision_pending: false })} />);
    expect(screen.getByRole('img', { name: 'Running now' })).toBeTruthy();
  });

  it('shows the open-decision ring for an item with a decision for the user', () => {
    render(<ListItemMark node={makeNode()} />);
    expect(screen.getByRole('img', { name: 'Open decision for you' })).toBeTruthy();
  });

  it('shows the staged dot and names it', () => {
    render(<ListItemMark node={makeNode({ waiting_on_user: false, decision_pending: false, decision_staged: true, work_state: 'open' })} />);
    expect(screen.getByRole('img', { name: 'Answer staged' })).toBeTruthy();
  });

  it('shows the yellow core and says the task is waiting on the user', () => {
    render(<ListItemMark node={makeNode({ entity_type: 'agent_task', work_state: 'waiting_user', waiting_on_user: true, decision_pending: false })} />);
    expect(screen.getByRole('img', { name: /Task waiting on you/ })).toBeTruthy();
  });

  it('shows the blue dot and names it for an agent task with an unread update', () => {
    const { container } = render(<ListItemMark node={makeNode({ entity_type: 'agent_task', work_state: 'done', waiting_on_user: false, decision_pending: false, unread: true })} />);
    expect(screen.getByRole('img', { name: 'Unread update' })).toBeTruthy();
    expect(container.querySelector('.constellation-state-swatch__unread')).toBeTruthy();
  });

  it('draws a calm item as just its type shape, with no state role', () => {
    const { container } = render(<ListItemMark node={makeNode({ entity_type: 'todo', work_state: 'open', waiting_on_user: false, decision_pending: false })} />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.querySelector('.constellation-legend__shape--todo')).toBeTruthy();
  });

  it('fades a finished item', () => {
    const { container } = render(<ListItemMark node={makeNode({ entity_type: 'todo', work_state: 'done', waiting_on_user: false, decision_pending: false })} />);
    expect(container.querySelector('.pensieve-item-mark.is-finished')).toBeTruthy();
  });
});

describe('LinkItemMark', () => {
  it('is hidden from assistive technology so a chip keeps its name', () => {
    const { container } = render(<LinkItemMark link={makeLink({ entity_type: 'agent_task', waiting_on_user: true, work_state: 'waiting_user' })} />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('GroupMark', () => {
  const keys = entityTypeKeySet([{ type_key: 'deal' }]);

  it('knows the built-in types and the types the result defines', () => {
    expect(keys.has('agent_task')).toBe(true);
    expect(keys.has('deal')).toBe(true);
    expect(keys.has('in_progress')).toBe(false);
  });

  it('shows the type shape for a group of that type', () => {
    const { container } = render(<GroupMark groupId="checklist_item" entityTypeKeys={keys} />);
    expect(container.querySelector('.constellation-legend__shape--step')).toBeTruthy();
  });

  it('shows the map\'s rings for the in progress and waiting on you groups', () => {
    const running = render(<GroupMark groupId="in_progress" entityTypeKeys={keys} />);
    expect(running.container.querySelector('.constellation-state-swatch--running')).toBeTruthy();
    const waiting = render(<GroupMark groupId="waiting_user" entityTypeKeys={keys} />);
    expect(waiting.container.querySelector('.constellation-state-swatch--decision')).toBeTruthy();
  });

  it('fades the mark of a finished group and draws nothing for an unknown group', () => {
    const done = render(<GroupMark groupId="done" entityTypeKeys={keys} />);
    expect(done.container.querySelector('.pensieve-item-mark.is-finished')).toBeTruthy();
    const unknown = render(<GroupMark groupId="2026-03" entityTypeKeys={keys} />);
    expect(unknown.container.innerHTML).toBe('');
  });
});

describe('RuleDot', () => {
  it('draws nothing when no rule matched', () => {
    const { container } = render(<RuleDot style={undefined} />);
    expect(container.innerHTML).toBe('');
    const unmatched = render(<RuleDot style={{ color: null, glow: 'none', scaleMultiplier: 1, opacity: 1, ringOverride: null, matchedRuleLabels: [] }} />);
    expect(unmatched.container.innerHTML).toBe('');
  });

  it('wears the rule color and names the rules that matched', () => {
    const { container } = render(<RuleDot style={{ color: 'danger', glow: 'soft', scaleMultiplier: 1, opacity: 1, ringOverride: null, matchedRuleLabels: ['Overdue', 'Big deal'] }} />);
    const dot = screen.getByRole('img', { name: 'Overdue, Big deal' });
    expect(dot.className).toContain('constellation-legend__dot--rule-danger');
    expect(dot.className).toContain('is-glowing');
    expect(container.querySelectorAll('span')).toHaveLength(1);
  });
});

describe('ItemStateTags', () => {
  it('tags a running task', () => {
    render(<ItemStateTags node={makeNode({ entity_type: 'agent_task', work_state: 'in_progress', waiting_on_user: false, decision_pending: false })} />);
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.queryByText('Needs you')).toBeNull();
  });

  it('tags an item with an open decision with the map\'s wording', () => {
    render(<ItemStateTags node={makeNode()} />);
    expect(screen.getByText('Needs you')).toBeTruthy();
  });

  it('tags a task waiting on the user once, not twice', () => {
    render(<ItemStateTags node={makeNode({ entity_type: 'agent_task', work_state: 'waiting_user', waiting_on_user: true, decision_pending: false })} />);
    expect(screen.getByText('Task waiting on you')).toBeTruthy();
    expect(screen.queryByText('Needs you')).toBeNull();
  });

  it('does not tag an item whose answer was already sent, because it shows the sent pill instead', () => {
    const { container } = render(<ItemStateTags node={makeNode({ pending_agent_action: true })} />);
    expect(container.innerHTML).toBe('');
  });

  it('tags a paused task as Paused and not as Running', () => {
    render(<ItemStateTags node={makeNode({ entity_type: 'agent_task', work_state: 'in_progress', waiting_on_user: false, paused: true })} />);
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.queryByText('Running')).toBeNull();
  });

  it('tags an agent task with an unread update, and nothing for one that was viewed', () => {
    const unread = render(<ItemStateTags node={makeNode({ entity_type: 'agent_task', work_state: 'done', waiting_on_user: false, decision_pending: false, unread: true })} />);
    expect(unread.getByText('Unread')).toBeTruthy();
    unread.unmount();
    const viewed = render(<ItemStateTags node={makeNode({ entity_type: 'agent_task', work_state: 'done', waiting_on_user: false, decision_pending: false })} />);
    expect(viewed.container.innerHTML).toBe('');
  });

  it('tags a task that is in progress and not paused as Running', () => {
    render(<ItemStateTags node={makeNode({ entity_type: 'agent_task', work_state: 'in_progress', waiting_on_user: false })} />);
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.queryByText('Paused')).toBeNull();
  });

  it('tags an unfinished item that is past its due date as overdue', () => {
    render(<ItemStateTags node={makeNode({ entity_type: 'todo', work_state: 'open', waiting_on_user: false, decision_pending: false, is_overdue: true })} />);
    expect(screen.getByText('Overdue')).toBeTruthy();
  });

  it('does not tag a finished item as overdue, even when it was late', () => {
    const { container } = render(<ItemStateTags node={makeNode({ entity_type: 'todo', work_state: 'done', waiting_on_user: false, decision_pending: false, is_overdue: true })} />);
    expect(container.innerHTML).toBe('');
  });

  it('does not tag a finished or calm item', () => {
    const done = render(<ItemStateTags node={makeNode({ work_state: 'done', waiting_on_user: false, decision_pending: false })} />);
    expect(done.container.innerHTML).toBe('');
    const calm = render(<ItemStateTags node={makeNode({ entity_type: 'todo', work_state: 'open', waiting_on_user: false, decision_pending: false })} />);
    expect(calm.container.innerHTML).toBe('');
  });
});
