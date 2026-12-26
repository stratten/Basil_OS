import type { GraphViewNode, GraphViewNodeLink, GraphViewResult } from '../../pensieveApi';

export function makeNode(overrides: Partial<GraphViewNode> = {}): GraphViewNode {
  return {
    id: 'n1',
    entity_type: 'checklist_item',
    display_name: 'Approve the budget',
    summary: 'Needs a yes or no',
    work_state: 'waiting_user',
    waiting_on_user: true,
    owner_session_id: 'task-1',
    owner_task_title: 'Plan the launch',
    source_record_id: 'ci-1',
    canonical_key: null,
    priority_num: null,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: 0,
    attributes: {},
    group_keys: ['all'],
    decision_pending: true,
    decision_staged: false,
    pending_agent_action: false,
    last_activity_at: '2026-03-01T10:00:00Z',
    next_follow_up_at: null,
    open_url: null,
    links: [],
    ...overrides,
  };
}

export function makeLink(overrides: Partial<GraphViewNodeLink> = {}): GraphViewNodeLink {
  return {
    edge_id: 'e1',
    edge_type: 'belongs_to',
    direction: 'outgoing',
    state: 'active',
    entity_id: 'ext-1',
    entity_type: 'topic',
    display_name: 'Launch topic',
    ...overrides,
  };
}

/** One group, `all`, holding every node, so the grouped cards render them in the order given. */
export function makeResult(nodes: GraphViewNode[], overrides: Partial<GraphViewResult> = {}): GraphViewResult {
  return {
    spec: {
      title: 'All Open Work',
      layout: 'grouped_cards',
      entity_types: ['agent_task', 'checklist_item', 'todo'],
      work_states: ['open', 'in_progress', 'waiting_user', 'waiting_external'],
      group_by_mode: 'work_state',
    },
    nodes,
    edges: [],
    groups: [
      {
        group_id: 'all',
        label: 'All',
        node_ids: nodes.map((node) => node.id),
        open_count: nodes.length,
        done_count: 0,
        waiting_on_user_count: 0,
        total_effort: 0,
      },
    ],
    stats: { node_count: nodes.length, total_matching_count: nodes.length, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
    coverage_warnings: [],
    ...overrides,
  };
}

/** The four items the host tests use: a running task, an item with an open decision (it belongs to the task), a task waiting on the user, and a finished to-do. */
export function hostNodes(): GraphViewNode[] {
  return [
    makeNode({
      id: 'plan',
      entity_type: 'agent_task',
      display_name: 'Plan the launch',
      work_state: 'in_progress',
      waiting_on_user: false,
      decision_pending: false,
      owner_session_id: 'task-1',
      source_record_id: 'task-1',
      owner_task_title: null,
      degree: 1,
    }),
    makeNode({
      id: 'budget',
      display_name: 'Approve the budget',
      degree: 1,
      links: [
        makeLink({ edge_id: 'e-plan', entity_id: 'plan', entity_type: 'agent_task', display_name: 'Plan the launch', source_record_id: 'task-1', work_state: 'in_progress' }),
      ],
    }),
    makeNode({
      id: 'waiting',
      entity_type: 'agent_task',
      display_name: 'Waiting task',
      work_state: 'waiting_user',
      waiting_on_user: true,
      decision_pending: false,
      owner_session_id: 'task-2',
      source_record_id: 'task-2',
      owner_task_title: null,
    }),
    makeNode({
      id: 'old',
      entity_type: 'todo',
      display_name: 'Old to-do',
      work_state: 'done',
      waiting_on_user: false,
      decision_pending: false,
      owner_session_id: null,
      source_record_id: 'todo-1',
      owner_task_title: null,
    }),
  ];
}
