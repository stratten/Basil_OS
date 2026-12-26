import { describe, expect, it } from 'vitest';
import { buildConstellationScene } from '../constellation/constellationScene';
import { contextEntityTypes, omitHiddenTypes, renderedEntityTypes } from '../contextTypes';
import type { GraphViewNode, GraphViewNodeLink, GraphViewResult } from '../pensieveApi';

function link(entityId: string, entityType: string, name: string): GraphViewNodeLink {
  return { edge_id: `edge-${entityId}`, edge_type: 'belongs_to', direction: 'outgoing', state: 'active', entity_id: entityId, entity_type: entityType, display_name: name };
}

function node(id: string, entityType: string, links: GraphViewNodeLink[] = []): GraphViewNode {
  return {
    id,
    entity_type: entityType,
    display_name: id,
    summary: '',
    work_state: 'open',
    waiting_on_user: false,
    owner_session_id: null,
    priority_num: null,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: links.length,
    attributes: {},
    group_keys: ['open'],
    links,
  };
}

function result(): GraphViewResult {
  const nodes = [
    node('task-1', 'agent_task', [link('client-acme', 'client', 'Acme'), link('person-1', 'contact', 'Ana')]),
    node('task-2', 'agent_task', [link('client-acme', 'client', 'Acme')]),
    node('client-acme', 'client'),
  ];
  return {
    spec: { title: 'Open work', layout: 'constellation_3d', entity_types: ['agent_task'], group_by_mode: 'work_state', include_edges: true },
    nodes,
    edges: [
      { id: 'e1', from_entity_id: 'task-1', to_entity_id: 'client-acme', edge_type: 'belongs_to', state: 'active', reason: '' },
      { id: 'e2', from_entity_id: 'task-2', to_entity_id: 'client-acme', edge_type: 'belongs_to', state: 'active', reason: '' },
      { id: 'e3', from_entity_id: 'task-1', to_entity_id: 'person-1', edge_type: 'relates_to', state: 'active', reason: '' },
      { id: 'e4', from_entity_id: 'task-1', to_entity_id: 'task-2', edge_type: 'depends_on', state: 'active', reason: '' },
    ],
    groups: [
      { group_id: 'open', label: 'Open', node_ids: ['task-1', 'task-2', 'client-acme'], open_count: 3, done_count: 0, waiting_on_user_count: 0, total_effort: 0 },
      { group_id: 'clients', label: 'Clients', node_ids: ['client-acme'], open_count: 1, done_count: 0, waiting_on_user_count: 0, total_effort: 0 },
    ],
    stats: { node_count: 3, edge_count: 4, waiting_on_user_count: 0, group_count: 2 },
    coverage_warnings: [],
  };
}

describe('renderedEntityTypes and contextEntityTypes', () => {
  it('lists the types of the returned items and of everything they link to, sorted and distinct', () => {
    expect(renderedEntityTypes(result())).toEqual(['agent_task', 'client', 'contact']);
  });

  it('leaves out the types the view itself lists when asked for context', () => {
    expect(contextEntityTypes(result(), ['agent_task'])).toEqual(['client', 'contact']);
    expect(contextEntityTypes(result(), ['agent_task', 'client'])).toEqual(['contact']);
  });

  it('is empty for no result', () => {
    expect(renderedEntityTypes(null)).toEqual([]);
    expect(renderedEntityTypes(undefined)).toEqual([]);
  });
});

describe('omitHiddenTypes', () => {
  it('returns the same object when nothing is hidden, so memoized consumers do not rebuild', () => {
    const original = result();
    expect(omitHiddenTypes(original, [])).toBe(original);
  });

  it('removes the hidden type\'s items, the edges that touch them, the links that point at them, and their group entries', () => {
    const filtered = omitHiddenTypes(result(), ['client']);
    expect(filtered.nodes.map((entry) => entry.id)).toEqual(['task-1', 'task-2']);
    expect(filtered.edges.map((edge) => edge.id)).toEqual(['e3', 'e4']);
    expect(filtered.nodes[0].links?.map((entry) => entry.entity_id)).toEqual(['person-1']);
    expect(filtered.nodes[1].links).toEqual([]);
    expect(filtered.groups.map((group) => group.group_id)).toEqual(['open']);
    expect(filtered.groups[0].node_ids).toEqual(['task-1', 'task-2']);
    expect(filtered.stats).toMatchObject({ node_count: 2, edge_count: 2, group_count: 1 });
  });

  it('removes a type that exists only as links, with the edges to its linked items', () => {
    const filtered = omitHiddenTypes(result(), ['contact']);
    expect(filtered.nodes.map((entry) => entry.id)).toEqual(['task-1', 'task-2', 'client-acme']);
    expect(filtered.nodes[0].links?.map((entry) => entry.entity_id)).toEqual(['client-acme']);
    expect(filtered.edges.map((edge) => edge.id)).toEqual(['e1', 'e2', 'e4']);
  });

  it('does not change the result it was given', () => {
    const original = result();
    const before = JSON.stringify(original);
    omitHiddenTypes(original, ['client', 'contact']);
    expect(JSON.stringify(original)).toBe(before);
  });

  it('keeps items that did not link to anything hidden as the same objects', () => {
    const original = result();
    const filtered = omitHiddenTypes(original, ['contact']);
    expect(filtered.nodes[1]).toBe(original.nodes[1]);
  });

  it('stops the map from drawing a placeholder hub for a hidden type', () => {
    const withHubs = result();
    withHubs.nodes = withHubs.nodes.filter((entry) => entry.id !== 'client-acme');
    const shown = buildConstellationScene(withHubs, { mode: 'solar_system' });
    expect(shown.nodes.some((entry) => entry.id === 'client-acme')).toBe(true);
    const hidden = buildConstellationScene(omitHiddenTypes(withHubs, ['client']), { mode: 'solar_system' });
    expect(hidden.nodes.some((entry) => entry.id === 'client-acme')).toBe(false);
    expect(hidden.nodes.some((entry) => entry.id === 'person-1')).toBe(true);
    expect(hidden.edges.every((edge) => edge.fromId !== 'client-acme' && edge.toId !== 'client-acme')).toBe(true);
  });
});
