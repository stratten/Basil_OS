import { describe, expect, it } from 'vitest';
import { buildConstellationScene, getSpotlightSets } from './constellationScene';
import type { GraphViewResult } from './graphLensApi';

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
    expect(urgentTask?.tone).toBe('attention');
    expect(activeTodo?.ring).toBe(2);
    expect(activeTodo?.tone).toBe('active');
    expect(contextMeeting?.ring).toBe(3);

    // Higher effort yields larger radius
    expect((urgentTask?.radius ?? 0) > (activeTodo?.radius ?? 0)).toBe(true);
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
});
