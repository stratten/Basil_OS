import { describe, expect, it } from 'vitest';
import type { GraphViewNode, GraphViewResult } from '../../pensieveApi';
import { buildConstellationScene, entityNeedsAnswer } from '../constellationScene';
import { buildTriageList, triageCounts } from '../constellationTriage';

function makeNode(id: string, overrides: Partial<GraphViewNode> = {}): GraphViewNode {
  return {
    id,
    entity_type: 'checklist_item',
    display_name: `Item ${id}`,
    source_record_id: id,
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
    group_keys: [],
    links: [],
    ...overrides,
  };
}

function makeResult(nodes: GraphViewNode[], renderRules: GraphViewResult['spec']['render_rules'] = []): GraphViewResult {
  return {
    spec: { title: 'Checklist', layout: 'constellation_3d', entity_types: ['checklist_item', 'agent_task'], group_by_mode: 'work_state', include_edges: true, render_rules: renderRules },
    nodes,
    edges: [],
    groups: [],
    stats: { node_count: nodes.length, edge_count: 0, waiting_on_user_count: nodes.length, group_count: 1 },
    coverage_warnings: [],
  };
}

describe('the attention ring means an open question', () => {
  it('rings a checklist step only while it has an open decision', () => {
    expect(entityNeedsAnswer({ entityType: 'checklist_item', waitingOnUser: true, decisionPending: true, workState: 'waiting_user' })).toBe(true);
    expect(entityNeedsAnswer({ entityType: 'checklist_item', waitingOnUser: true, decisionPending: false, workState: 'waiting_user' })).toBe(false);
    expect(entityNeedsAnswer({ entityType: 'checklist_item', waitingOnUser: true, workState: 'waiting_user' })).toBe(false);
  });

  it('keeps ringing an agent task that is waiting on the user, and never rings finished items', () => {
    expect(entityNeedsAnswer({ entityType: 'agent_task', waitingOnUser: true, workState: 'waiting_user' })).toBe(true);
    expect(entityNeedsAnswer({ entityType: 'agent_task', waitingOnUser: false, workState: 'in_progress' })).toBe(false);
    expect(entityNeedsAnswer({ entityType: 'checklist_item', waitingOnUser: true, decisionPending: true, workState: 'done' })).toBe(false);
  });

  it('does not ring on priority or severity by default, but a render rule can add that ring', () => {
    const urgent = makeNode('urgent', { priority_num: 5, severity_num: 4, waiting_on_user: false, work_state: 'in_progress' });
    const plain = makeNode('plain', { waiting_on_user: false, work_state: 'in_progress' });
    const base = buildConstellationScene(makeResult([urgent, plain]), { mode: 'clusters' });
    for (const node of base.nodes) {
      expect(entityNeedsAnswer(node)).toBe(false);
      expect(node.renderStyle?.glow ?? 'none').toBe('none');
    }

    const styled = buildConstellationScene(
      makeResult([urgent, plain], [{ id: 'p3', label: 'Priority 3 or above', when: { priority_gte: 3 }, style: { glow: 'soft' } }]),
      { mode: 'clusters' },
    );
    expect(styled.nodes.find((n) => n.id === 'urgent')?.renderStyle?.glow).toBe('soft');
    expect(styled.nodes.find((n) => n.id === 'plain')?.renderStyle?.glow ?? 'none').toBe('none');
  });

  it('lets a render rule target items with an open decision', () => {
    const asking = makeNode('asking', { decision_pending: true });
    const waiting = makeNode('waiting');
    const scene = buildConstellationScene(
      makeResult([asking, waiting], [{ id: 'd', label: 'Open decision', when: { decision_pending: true }, style: { color: 'warning', glow: 'pulse' } }]),
      { mode: 'clusters' },
    );
    expect(scene.nodes.find((n) => n.id === 'asking')?.renderStyle?.glow).toBe('pulse');
    expect(scene.nodes.find((n) => n.id === 'waiting')?.renderStyle?.glow ?? 'none').toBe('none');
  });

  it('keeps a waiting step without a decision in full color even though it has no ring', () => {
    const scene = buildConstellationScene(makeResult([makeNode('waiting')]), { mode: 'clusters' });
    const waiting = scene.nodes.find((n) => n.id === 'waiting');
    expect(waiting?.tone).toBe('attention');
    expect(waiting && entityNeedsAnswer(waiting)).toBe(false);
  });
});

describe('triage scopes', () => {
  const nodes = [
    makeNode('decision-low', { decision_pending: true, priority_num: 1 }),
    makeNode('decision-high', { decision_pending: true, priority_num: 4 }),
    makeNode('plain-waiting-high', { priority_num: 5 }),
    makeNode('plain-waiting-low'),
    makeNode('task-waiting', { entity_type: 'agent_task', priority_num: 2 }),
    makeNode('sent', { decision_pending: false, pending_agent_action: true }),
    makeNode('finished', { work_state: 'done', waiting_on_user: false }),
  ];

  it('counts open decisions separately from everything waiting on the user', () => {
    expect(triageCounts(nodes)).toEqual({ decisions: 3, all: 5 });
  });

  it('lists only open decisions, highest priority first, when triaging decisions', () => {
    expect(buildTriageList(nodes, 'decisions').map((item) => item.id)).toEqual(['decision-high', 'task-waiting', 'decision-low']);
  });

  it('lists open decisions first and then the rest by priority when triaging everything', () => {
    expect(buildTriageList(nodes, 'all').map((item) => item.id)).toEqual([
      'decision-high',
      'task-waiting',
      'decision-low',
      'plain-waiting-high',
      'plain-waiting-low',
    ]);
  });

  it('returns nothing for an empty view', () => {
    expect(triageCounts([])).toEqual({ decisions: 0, all: 0 });
    expect(buildTriageList([], 'all')).toEqual([]);
  });
});
