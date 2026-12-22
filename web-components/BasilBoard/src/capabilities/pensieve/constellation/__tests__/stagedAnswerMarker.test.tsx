import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ConstellationView from '../ConstellationView';
import PensieveCardsView from '../../list/PensieveCardsView';
import type { GraphViewNode, GraphViewResult } from '../../pensieveApi';

vi.mock('../../../../services/bridge', () => ({ openExternalUrl: vi.fn() }));

function makeNode(id: string, name: string, overrides: Partial<GraphViewNode> = {}): GraphViewNode {
  return {
    id,
    entity_type: 'checklist_item',
    display_name: name,
    source_record_id: `item-${id}`,
    summary: '',
    work_state: 'waiting_user',
    waiting_on_user: true,
    owner_session_id: 'root-1',
    priority_num: null,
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
    spec: { title: 'All Open Work', layout: 'constellation_3d', entity_types: ['checklist_item'], group_by_mode: 'work_state', include_edges: true },
    nodes,
    edges: [],
    groups: [],
    stats: { node_count: nodes.length, edge_count: 0, waiting_on_user_count: nodes.length, group_count: 1 },
    coverage_warnings: [],
  };
}

afterEach(() => cleanup());

describe('staged answer marker', () => {
  it('puts a green dot on a map node whose answer is staged, and only on that node', () => {
    render(
      <ConstellationView
        result={makeResult([makeNode('a', 'Staged item', { decision_staged: true }), makeNode('b', 'Plain item')])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    const staged = screen.getByRole('button', { name: /Staged item/ });
    expect(staged.querySelector('.constellation-node__staged-dot')).not.toBeNull();
    expect(staged.getAttribute('aria-label')).toContain('answer staged');
    const plain = screen.getByRole('button', { name: /Plain item/ });
    expect(plain.querySelector('.constellation-node__staged-dot')).toBeNull();
    expect(plain.getAttribute('aria-label')).not.toContain('answer staged');
  });

  it('moves the dot off the center when the effort number is drawn there', () => {
    render(
      <ConstellationView
        result={makeResult([makeNode('a', 'Estimated item', { decision_staged: true, effort_num: 3 })])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    const dot = screen.getByRole('button', { name: /Estimated item/ }).querySelector('.constellation-node__staged-dot');
    expect(Number(dot?.getAttribute('cx'))).toBeGreaterThan(0);
    expect(Number(dot?.getAttribute('cy'))).toBeLessThan(0);
  });

  it('shows an Answer staged pill on a list card whose answer is staged', () => {
    const result = makeResult([makeNode('a', 'Staged item', { decision_staged: true }), makeNode('b', 'Plain item')]);
    render(
      <PensieveCardsView
        groups={[{ group_id: 'waiting_user', label: 'Waiting', node_ids: ['a', 'b'], open_count: 2, done_count: 0, waiting_on_user_count: 2, total_effort: 0 }]}
        nodeById={new Map(result.nodes.map((node) => [node.id, node]))}
        expandedLinksByKey={{}}
        onToggleLinksExpanded={vi.fn()}
        onSelectLink={vi.fn()}
        onOpenNode={vi.fn()}
      />,
    );
    expect(screen.getAllByText('Answer staged')).toHaveLength(1);
  });
});
