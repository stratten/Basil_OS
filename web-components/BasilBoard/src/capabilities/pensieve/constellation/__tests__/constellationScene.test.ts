import { describe, expect, it } from 'vitest';
import { buildConstellationScene, getSpotlightSets, nodeNeedsAttention } from '../constellationScene';
import type { GraphViewResult } from '../../pensieveApi';

function makeSampleResult(): GraphViewResult {
  return {
    spec: {
      title: 'All Open Work',
      layout: 'constellation_3d',
      entity_types: ['agent_task', 'checklist_item', 'todo'],
      group_by_mode: 'work_state',
      include_edges: true,
    },
    nodes: [
      {
        id: 'task-1',
        entity_type: 'agent_task',
        display_name: 'Prepare Acme SLA',
        source_record_id: 'root-1',
        summary: 'Draft redlines',
        work_state: 'waiting_user',
        waiting_on_user: true,
        owner_session_id: 'root-1',
        priority_num: 4,
        severity_num: 3,
        effort_num: 8,
        due_at: '2026-12-20',
        degree: 2,
        attributes: { priority: 'urgent', effort: 8 },
        group_keys: ['waiting_user'],
        links: [
          {
            edge_id: 'e-hub-1',
            edge_type: 'belongs_to',
            direction: 'outgoing',
            state: 'active',
            entity_id: 'client-acme',
            entity_type: 'client',
            display_name: 'Acme Corp',
          },
        ],
      },
      {
        id: 'todo-1',
        entity_type: 'todo',
        display_name: 'Send SOC2 report',
        source_record_id: 'todo-rec-1',
        summary: '',
        work_state: 'open',
        waiting_on_user: false,
        owner_session_id: null,
        priority_num: 2,
        severity_num: null,
        effort_num: 3,
        due_at: null,
        degree: 1,
        attributes: {},
        group_keys: ['open'],
        links: [
          {
            edge_id: 'e-hub-2',
            edge_type: 'belongs_to',
            direction: 'outgoing',
            state: 'active',
            entity_id: 'client-acme',
            entity_type: 'client',
            display_name: 'Acme Corp',
          },
        ],
      },
      {
        id: 'meeting-1',
        entity_type: 'meeting',
        display_name: 'Acme Kickoff Call',
        source_record_id: 'mtg-1',
        summary: '',
        work_state: 'done',
        waiting_on_user: false,
        owner_session_id: null,
        priority_num: null,
        severity_num: null,
        effort_num: null,
        due_at: null,
        degree: 1,
        attributes: {},
        group_keys: ['done'],
        links: [
          {
            edge_id: 'e-hub-3',
            edge_type: 'mentions',
            direction: 'outgoing',
            state: 'suggested',
            entity_id: 'client-acme',
            entity_type: 'client',
            display_name: 'Acme Corp',
          },
        ],
      },
    ],
    edges: [],
    groups: [],
    stats: {
      node_count: 3,
      edge_count: 3,
      waiting_on_user_count: 1,
      group_count: 3,
    },
    coverage_warnings: [],
  };
}

describe('buildConstellationScene', () => {
  it('promotes linked conceptual hub as focal sun and places orbiters into urgency/active/context rings', () => {
    const scene = buildConstellationScene(makeSampleResult(), { mode: 'solar_system' });

    expect(scene.focalNodeId).toBe('client-acme');
    const focal = scene.nodes.find((n) => n.id === 'client-acme');
    const urgentTask = scene.nodes.find((n) => n.id === 'task-1');
    const activeTodo = scene.nodes.find((n) => n.id === 'todo-1');
    const contextMeeting = scene.nodes.find((n) => n.id === 'meeting-1');

    expect(focal?.isFocal).toBe(true);
    expect(focal?.ring).toBe(0);
    expect(urgentTask?.ring).toBe(1);
    // Agent tasks stay blue even when they need the user; the attention ring carries that signal.
    expect(urgentTask?.tone).toBe('active');
    expect(urgentTask && nodeNeedsAttention(urgentTask)).toBe(true);
    expect(activeTodo?.ring).toBe(2);
    expect(activeTodo?.tone).toBe('active');
    expect(contextMeeting?.ring).toBe(3);

    // Higher effort yields larger radius
    expect((urgentTask?.radius ?? 0) > (activeTodo?.radius ?? 0)).toBe(true);
  });

  it('keeps the kind tone for finished items and flags them as finished instead of graying them', () => {
    const result = makeSampleResult();
    result.nodes[0] = { ...result.nodes[0], work_state: 'done', waiting_on_user: false };
    const scene = buildConstellationScene(result, { mode: 'solar_system' });
    const finishedTask = scene.nodes.find((n) => n.id === 'task-1');
    const finishedMeeting = scene.nodes.find((n) => n.id === 'meeting-1');
    const openTodo = scene.nodes.find((n) => n.id === 'todo-1');

    expect(finishedTask?.tone).toBe('active');
    expect(finishedTask?.isFinished).toBe(true);
    // Priority 4 / severity 3 no longer demand attention once the item is finished.
    expect(finishedTask && nodeNeedsAttention(finishedTask)).toBe(false);
    expect(finishedMeeting?.tone).toBe('context');
    expect(finishedMeeting?.isFinished).toBe(true);
    expect(openTodo?.isFinished).toBe(false);
  });

  it('assigns shape by entity kind independently of state tone', () => {
    const result = makeSampleResult();
    result.nodes.push({
      id: 'step-1',
      entity_type: 'checklist_item',
      display_name: 'Pull latest contract',
      source_record_id: 'chk-1',
      summary: '',
      work_state: 'in_progress',
      waiting_on_user: false,
      owner_session_id: 'root-1',
      priority_num: null,
      severity_num: null,
      effort_num: null,
      due_at: null,
      degree: 1,
      attributes: {},
      group_keys: ['in_progress'],
      links: [
        {
          edge_id: 'e-hub-4',
          edge_type: 'belongs_to',
          direction: 'outgoing',
          state: 'active',
          entity_id: 'client-acme',
          entity_type: 'client',
          display_name: 'Acme Corp',
        },
      ],
    });
    result.nodes.push({
      id: 'step-urgent',
      entity_type: 'checklist_item',
      display_name: 'Approve redlines',
      source_record_id: 'chk-2',
      summary: '',
      work_state: 'waiting_user',
      waiting_on_user: true,
      owner_session_id: 'root-1',
      priority_num: null,
      severity_num: null,
      effort_num: null,
      due_at: null,
      degree: 1,
      attributes: {},
      group_keys: ['waiting_user'],
      links: [
        {
          edge_id: 'e-hub-5',
          edge_type: 'belongs_to',
          direction: 'outgoing',
          state: 'active',
          entity_id: 'client-acme',
          entity_type: 'client',
          display_name: 'Acme Corp',
        },
      ],
    });
    const scene = buildConstellationScene(result, { mode: 'solar_system' });
    const byId = (id: string) => scene.nodes.find((n) => n.id === id);

    // Checklist items that need the user keep the full-intensity solid orb.
    expect(byId('step-urgent')?.tone).toBe('attention');
    expect(byId('step-urgent')?.form).toBe('orb');

    expect(byId('task-1')?.form).toBe('orb');
    expect(byId('task-1')?.tone).toBe('active');
    expect(byId('step-1')?.form).toBe('step');
    expect(byId('step-1')?.tone).toBe('active');
    expect(byId('todo-1')?.form).toBe('todo');
    expect(byId('todo-1')?.tone).toBe('active');
    expect(byId('meeting-1')?.form).toBe('orb');
    expect(byId('client-acme')?.form).toBe('orb');
  });

  it('builds global multi-hub cluster layout and computes hover spotlight sets', () => {
    const scene = buildConstellationScene(makeSampleResult(), { mode: 'clusters' });
    expect(scene.mode).toBe('clusters');
    expect(scene.nodes.length).toBe(4);

    const spotlight = getSpotlightSets(scene, 'task-1');
    expect(spotlight).not.toBeNull();
    expect(spotlight?.nodeIds.has('task-1')).toBe(true);
    expect(spotlight?.nodeIds.has('client-acme')).toBe(true);
    expect(spotlight?.nodeIds.has('meeting-1')).toBe(false);
  });

  it('marks no item focal in the global cluster layout, so no top-ranked hub keeps a pinned, emphasized label', () => {
    const scene = buildConstellationScene(makeSampleResult(), { mode: 'clusters' });
    expect(scene.nodes.some((node) => node.tone === 'hub')).toBe(true);
    expect(scene.nodes.filter((node) => node.isFocal)).toEqual([]);
  });

  it('keeps Focus Solar System strictly within 1-hop and 2-hop neighbors while Global Clusters renders >6 separate task hubs', () => {
    const bigTaskNodes: GraphViewResult['nodes'] = [
      {
        id: 'task-giant',
        entity_type: 'agent_task',
        display_name: 'Giant Task',
        source_record_id: 'giant',
        summary: '',
        work_state: 'in_progress',
        waiting_on_user: false,
        owner_session_id: 'giant',
        priority_num: 3,
        severity_num: null,
        effort_num: 8,
        due_at: null,
        degree: 55,
        attributes: {},
        group_keys: ['in_progress'],
        links: [],
      },
      ...Array.from({ length: 55 }, (_, i) => ({
        id: `chk-${i}`,
        entity_type: 'checklist_item',
        display_name: `Checklist ${i}`,
        source_record_id: `chk-rec-${i}`,
        summary: '',
        work_state: i < 5 ? 'waiting_user' : 'open',
        waiting_on_user: i < 5,
        owner_session_id: 'giant',
        priority_num: null,
        severity_num: null,
        effort_num: null,
        due_at: null,
        degree: 1,
        attributes: {},
        group_keys: ['open'],
        links: [
          {
            edge_id: `e-chk-${i}`,
            edge_type: 'belongs_to',
            direction: 'outgoing' as const,
            state: 'active',
            entity_id: 'task-giant',
            entity_type: 'agent_task',
            display_name: 'Giant Task',
          },
          ...(i === 0
            ? [
                {
                  edge_id: 'e-second-hop',
                  edge_type: 'relates_to',
                  direction: 'outgoing' as const,
                  state: 'active',
                  entity_id: 'topic-related',
                  entity_type: 'topic',
                  display_name: 'Related Topic',
                },
              ]
            : []),
        ],
      })),
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `task-other-${i}`,
        entity_type: 'agent_task',
        display_name: `Other Task ${i}`,
        source_record_id: `other-${i}`,
        summary: '',
        work_state: 'open',
        waiting_on_user: false,
        owner_session_id: `other-${i}`,
        priority_num: 2,
        severity_num: null,
        effort_num: 3,
        due_at: null,
        degree: 1,
        attributes: {},
        group_keys: ['open'],
        links: [],
      })),
    ];

    const multiResult: GraphViewResult = {
      spec: {
        title: 'All Open Work',
        layout: 'constellation_3d',
        entity_types: ['agent_task', 'checklist_item'],
        group_by_mode: 'work_state',
        include_edges: true,
      },
      nodes: bigTaskNodes,
      edges: [],
      groups: [],
      stats: { node_count: bigTaskNodes.length, edge_count: 56, waiting_on_user_count: 5, group_count: 2 },
      coverage_warnings: [],
    };

    const solar = buildConstellationScene(multiResult, { mode: 'solar_system', focalNodeId: 'task-giant' });
    // Unrelated disconnected tasks are excluded from Focus Solar System.
    const visibleOtherTasks = solar.nodes.filter((n) => n.id.startsWith('task-other-'));
    expect(visibleOtherTasks.length).toBe(0);
    // 2-hop related concepts connected to a direct neighbor DO appear in Ring 3.
    const secondHopTopic = solar.nodes.find((n) => n.id === 'topic-related');
    expect(secondHopTopic).toBeDefined();
    expect(secondHopTopic?.ring).toBe(3);

    // Global Clusters still shows all 10 separate top-level task hubs.
    const clusters = buildConstellationScene(multiResult, { mode: 'clusters' });
    const visibleClusterHubs = clusters.nodes.filter((n) => n.entityType === 'agent_task' && n.ring === 0);
    expect(visibleClusterHubs.length).toBe(10);
  });

  it('places outer-ring links next to the inner-ring items they connect to so connectors stay short', () => {
    const base = makeSampleResult();
    const items = Array.from({ length: 6 }, (_, idx) => ({
      ...base.nodes[0],
      id: `item-${idx}`,
      entity_type: 'checklist_item',
      display_name: `Waiting item ${idx}`,
      source_record_id: `item-rec-${idx}`,
      waiting_on_user: true,
      work_state: 'waiting_user',
      links: [
        { edge_id: `e-task-${idx}`, edge_type: 'belongs_to', direction: 'outgoing' as const, state: 'active', entity_id: 'task-hub', entity_type: 'agent_task', display_name: 'Inbox Review' },
        { edge_id: `e-ext-${idx}`, edge_type: 'touches', direction: 'outgoing' as const, state: 'active', entity_id: `ext-${idx}`, entity_type: 'external_record', display_name: `gmail:thread:${idx}` },
      ],
    }));
    const hub = { ...base.nodes[0], id: 'task-hub', display_name: 'Inbox Review', links: [] };
    const scene = buildConstellationScene({ ...base, nodes: [hub, ...items] }, { mode: 'solar_system', focalNodeId: 'task-hub' });

    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    let totalLength = 0;
    for (let idx = 0; idx < 6; idx += 1) {
      const item = byId.get(`item-${idx}`)!;
      const ext = byId.get(`ext-${idx}`)!;
      expect(item.ring).toBe(1);
      expect(ext.ring).toBe(3);
      const diff = Math.abs(Math.atan2(item.y, item.x) - Math.atan2(ext.y, ext.x));
      expect(Math.min(diff, Math.PI * 2 - diff)).toBeLessThan(0.05);
      totalLength += Math.hypot(item.x - ext.x, item.y - ext.y);
    }
    // Radial connectors span only the gap between rings 1 and 3 (145 to 365).
    expect(totalLength).toBeLessThan(6 * 240);
  });

  it('uses every loaded item, keeps link waiting state on placeholders, and lifts a hub cap only when expanded', () => {
    const base = makeSampleResult();
    const fillers = Array.from({ length: 130 }, (_, idx) => ({
      ...base.nodes[1],
      id: `filler-${idx}`,
      display_name: `Filler ${idx}`,
      source_record_id: `filler-rec-${idx}`,
      links: [],
    }));
    const bigTask = {
      ...base.nodes[0],
      id: 'task-big',
      display_name: 'Delegating Call To-Dos',
      links: Array.from({ length: 60 }, (_, idx) => ({
        edge_id: `e-item-${idx}`,
        edge_type: 'belongs_to',
        direction: 'incoming' as const,
        state: 'active',
        entity_id: `item-${idx}`,
        entity_type: 'checklist_item',
        display_name: `Waiting item ${idx}`,
        work_state: 'waiting_user',
        waiting_on_user: true,
      })),
    };
    const result: GraphViewResult = { ...base, nodes: [...fillers, bigTask] };

    const clusters = buildConstellationScene(result, { mode: 'clusters' });
    expect(clusters.linkedCountById.get('task-big')).toBe(60);
    const placeholder = clusters.nodes.find((n) => n.id === 'item-0');
    expect(placeholder?.waitingOnUser).toBe(true);
    expect(placeholder?.workState).toBe('waiting_user');
    const countLinked = (scene: ReturnType<typeof buildConstellationScene>) =>
      scene.edges.filter((e) => e.fromId === 'task-big' || e.toId === 'task-big').length;
    const childIds = new Set(clusters.nodes.filter((n) => n.ring !== 0).map((n) => n.id));
    const childLinks = clusters.edges.filter(
      (e) => (e.toId === 'task-big' && childIds.has(e.fromId)) || (e.fromId === 'task-big' && childIds.has(e.toId)),
    );
    expect(childLinks.length).toBe(18);
    expect(countLinked(clusters)).toBeLessThan(60);

    const expandedClusters = buildConstellationScene(result, { mode: 'clusters', expandedNodeIds: new Set(['task-big']) });
    expect(countLinked(expandedClusters)).toBe(60);

    const solar = buildConstellationScene(result, { mode: 'solar_system', focalNodeId: 'task-big' });
    expect(countLinked(solar)).toBe(48);
    const expandedSolar = buildConstellationScene(result, {
      mode: 'solar_system',
      focalNodeId: 'task-big',
      expandedNodeIds: new Set(['task-big']),
    });
    expect(countLinked(expandedSolar)).toBe(60);
  });

  it('carries a task\'s next follow-up time onto its node, and leaves other nodes without one', () => {
    const base = makeSampleResult();
    const result: GraphViewResult = {
      ...base,
      nodes: base.nodes.map((node, index) => (index === 0 ? { ...node, next_follow_up_at: '2026-12-21T23:51:32Z' } : node)),
    };
    const scene = buildConstellationScene(result, { mode: 'clusters' });
    const withFollowUp = scene.nodes.filter((node) => node.nextFollowUpMs != null);
    expect(withFollowUp.map((node) => node.id)).toEqual([base.nodes[0].id]);
    expect(withFollowUp[0].nextFollowUpMs).toBe(Date.parse('2026-12-21T23:51:32Z'));
  });

  describe('linked items the view already filtered out', () => {
    const link = (id: string, workState: string | null, type = 'checklist_item') => ({
      edge_id: `edge-${id}`,
      edge_type: 'belongs_to',
      direction: 'incoming' as const,
      state: 'active',
      entity_id: id,
      entity_type: type,
      display_name: `Linked ${id}`,
      work_state: workState,
    });
    const resultWith = (specExtras: Partial<GraphViewResult['spec']>): GraphViewResult => ({
      spec: { title: 'Focus', layout: 'constellation_3d', entity_types: ['checklist_item'], group_by_mode: 'work_state', include_edges: true, ...specExtras } as GraphViewResult['spec'],
      nodes: [
        {
          id: 'hub-task',
          entity_type: 'agent_task',
          display_name: 'Hub task',
          source_record_id: 'root-1',
          summary: '',
          work_state: 'in_progress',
          waiting_on_user: false,
          owner_session_id: 'root-1',
          priority_num: null,
          severity_num: null,
          effort_num: null,
          due_at: null,
          degree: 4,
          attributes: {},
          group_keys: ['in_progress'],
          links: [link('done-item', 'done'), link('canceled-item', 'canceled'), link('open-item', 'open'), link('topic-1', null, 'topic'), link('parent-task', 'done', 'agent_task')],
        },
      ],
      edges: [],
      groups: [],
      stats: { node_count: 1, total_matching_count: 1, edge_count: 0, waiting_on_user_count: 0, group_count: 0 },
      coverage_warnings: [],
    });
    const ids = (result: GraphViewResult) => buildConstellationScene(result, { mode: 'clusters' }).nodes.map((n) => n.id).sort();

    it('still draws finished linked items as placeholders when the view does not hide them', () => {
      expect(ids(resultWith({}))).toEqual(['canceled-item', 'done-item', 'hub-task', 'open-item', 'parent-task', 'topic-1']);
    });

    it('keeps a finished parent task visible as context for checklist items when the view hides finished work', () => {
      expect(ids(resultWith({ hide_finished: true }))).toContain('parent-task');
    });

    it('filters every kind of linked item when the view lists no particular type', () => {
      expect(ids(resultWith({ hide_finished: true, entity_types: [] }))).toEqual(['hub-task', 'open-item', 'topic-1']);
    });

    it('does not put finished items back as placeholders when the view hides finished work', () => {
      expect(ids(resultWith({ hide_finished: true }))).toEqual(['hub-task', 'open-item', 'parent-task', 'topic-1']);
    });

    it('hides finished checklist items around a task in a task-only view, because they belong to the task rather than serving as context', () => {
      expect(ids(resultWith({ hide_finished: true, entity_types: ['agent_task'] }))).toEqual(['hub-task', 'open-item', 'topic-1']);
    });

    it('still draws finished checklist items around a task in a task-only view when finished items are shown', () => {
      expect(ids(resultWith({ entity_types: ['agent_task'] }))).toEqual(['canceled-item', 'done-item', 'hub-task', 'open-item', 'parent-task', 'topic-1']);
    });

    it('keeps finished checklist items around a task when the view keeps finished items on open tasks', () => {
      expect(ids(resultWith({ hide_finished: true, keep_finished_on_open_tasks: true, entity_types: ['agent_task'] }))).toEqual(['canceled-item', 'done-item', 'hub-task', 'open-item', 'topic-1']);
    });

    it('keeps the parent task and topics as context while a state filter drops listed-kind items outside it', () => {
      expect(ids(resultWith({ work_states: ['open'] }))).toEqual(['hub-task', 'open-item', 'parent-task', 'topic-1']);
    });

    it('drops listed-kind work items, but not the parent task or context hubs, when a recency filter is on', () => {
      expect(ids(resultWith({ active_within_days: 4 }))).toEqual(['hub-task', 'parent-task', 'topic-1']);
    });
  });
});
