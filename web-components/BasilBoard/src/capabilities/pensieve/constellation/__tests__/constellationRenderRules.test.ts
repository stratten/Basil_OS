import { describe, expect, it } from 'vitest';
import { buildConstellationScene } from '../constellationScene';
import type { GraphViewResult } from '../../pensieveApi';

function makeResult(renderRules: NonNullable<GraphViewResult['spec']['render_rules']>): GraphViewResult {
  return {
    spec: {
      title: 'Cloud First Deliverables',
      layout: 'constellation_3d',
      entity_types: ['client', 'agent_task', 'checklist_item', 'external_record'],
      group_by_mode: 'entity_type',
      focus_entity_id: 'client-cf',
      render_rules: renderRules,
    },
    nodes: [
      {
        id: 'client-cf',
        entity_type: 'client',
        display_name: 'Cloud First',
        summary: 'Client hub',
        work_state: null,
        waiting_on_user: false,
        owner_session_id: null,
        priority_num: null,
        severity_num: null,
        effort_num: null,
        due_at: null,
        degree: 2,
        hop_distance: 0,
        has_local_work_links: true,
        is_overdue: false,
        is_stale_external: false,
        attributes: {},
        group_keys: ['client'],
      },
      {
        id: 'deliv-1',
        entity_type: 'checklist_item',
        display_name: 'Q4 Security Audit Signoff',
        summary: 'Needs verification',
        work_state: 'open',
        waiting_on_user: false,
        owner_session_id: 'sess-1',
        priority_num: 3,
        severity_num: 4,
        effort_num: 2,
        due_at: null,
        degree: 1,
        hop_distance: 1,
        has_local_work_links: true,
        is_overdue: false,
        is_stale_external: false,
        attributes: { verification_status: 'needs_verification' },
        group_keys: ['checklist_item'],
      },
      {
        id: 'sf-1',
        entity_type: 'external_record',
        display_name: 'Salesforce Opp #42',
        summary: 'No local task yet',
        work_state: 'open',
        waiting_on_user: false,
        owner_session_id: null,
        priority_num: 2,
        severity_num: 1,
        effort_num: null,
        due_at: null,
        degree: 1,
        hop_distance: 1,
        has_local_work_links: false,
        is_overdue: false,
        is_stale_external: true,
        attributes: {},
        group_keys: ['external_record'],
      },
    ],
    edges: [
      { id: 'e1', from_entity_id: 'deliv-1', to_entity_id: 'client-cf', edge_type: 'belongs_to', state: 'active', reason: '' },
      { id: 'e2', from_entity_id: 'sf-1', to_entity_id: 'client-cf', edge_type: 'belongs_to', state: 'active', reason: '' },
    ],
    groups: [],
    stats: { node_count: 3, edge_count: 2, waiting_on_user_count: 0, group_count: 0 },
    coverage_warnings: [],
    type_definitions: [
      {
        type_key: 'client',
        label: 'Client',
        plural_label: 'Clients',
        description: '',
        icon_hint: 'tag',
        is_hub: true,
        default_layout: 'constellation_3d',
        is_builtin: false,
        status: 'active',
      },
    ],
  };
}

describe('declarative GraphViewSpec render_rules', () => {
  it('applies red glow, scale, ring override, and dynamic legend entries from entity + view-derived predicates', () => {
    const result = makeResult([
      {
        id: 'unverified-deliv',
        label: 'Unverified deliverable',
        when: {
          work_states: ['open', 'in_progress'],
          attribute_matches: [{ key: 'verification_status', op: 'in', value: ['needs_verification', 'unverified'] }],
        },
        style: {
          color: 'danger',
          glow: 'pulse',
          scale: 1.5,
          ring_override: 1,
        },
      },
      {
        id: 'unworked-external',
        label: 'Unworked external record',
        when: {
          entity_types: ['external_record'],
          has_local_work_links: false,
          is_stale_external: true,
        },
        style: {
          color: 'warning',
          glow: 'soft',
          opacity: 0.85,
        },
      },
    ]);

    const scene = buildConstellationScene(result, { mode: 'solar_system', focalNodeId: 'client-cf' });
    const deliv = scene.nodes.find((n) => n.id === 'deliv-1')!;
    const sf = scene.nodes.find((n) => n.id === 'sf-1')!;

    expect(deliv.renderStyle?.color).toBe('danger');
    expect(deliv.renderStyle?.glow).toBe('pulse');
    expect(deliv.renderStyle?.scaleMultiplier).toBe(1.5);
    expect(deliv.ring).toBe(1);

    expect(sf.renderStyle?.color).toBe('warning');
    expect(sf.renderStyle?.glow).toBe('soft');
    expect(sf.renderStyle?.opacity).toBe(0.85);

    expect(scene.dynamicLegendItems.map((i) => i.label)).toEqual([
      'Unverified deliverable',
      'Unworked external record',
    ]);
  });
});
