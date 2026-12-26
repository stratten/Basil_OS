import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import * as THREE from 'three';
import ConstellationView from '../ConstellationView';
import { computeOrbVisuals, type ResolvedConstellationPalette } from '../constellation3dVisuals';
import { nodeStateRing } from '../constellationNodeModel';
import type { ConstellationNode } from '../constellationTypes';
import PensieveCardsView from '../../list/PensieveCardsView';
import { listItemFromLink } from '../../list/listItems';
import { buildConstellationScene } from '../constellationScene';
import type { GraphViewNode, GraphViewNodeLink, GraphViewResult } from '../../pensieveApi';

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

  it('turns the amber needs-you ring green on a node whose answer is staged, and leaves the others amber', () => {
    render(
      <ConstellationView
        result={makeResult([
          makeNode('a', 'Staged item', { decision_pending: true, decision_staged: true }),
          makeNode('b', 'Asking item', { decision_pending: true }),
          makeNode('c', 'Plain item'),
        ])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    const halo = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.constellation-node__halo');
    expect(halo(/Staged item/)?.classList.contains('constellation-node__halo--staged')).toBe(true);
    expect(halo(/Staged item/)?.classList.contains('is-hidden')).toBe(false);
    expect(halo(/Asking item/)?.classList.contains('constellation-node__halo--staged')).toBe(false);
    expect(halo(/Asking item/)?.classList.contains('is-hidden')).toBe(false);
    expect(halo(/Plain item/)?.classList.contains('constellation-node__halo--staged')).toBe(false);
  });

  describe('on a checklist item drawn only from its task\'s link, when the view lists agent tasks', () => {
    const taskView = () => {
      const link = (id: string, name: string, flags: Partial<GraphViewNodeLink>): GraphViewNodeLink => ({
        edge_id: `edge-${id}`, edge_type: 'belongs_to', direction: 'incoming', state: 'active', entity_id: id, entity_type: 'checklist_item',
        display_name: name, work_state: 'waiting_user', waiting_on_user: true, ...flags,
      });
      const task = makeNode('task', 'The task', {
        entity_type: 'agent_task',
        work_state: 'in_progress',
        waiting_on_user: false,
        links: [
          link('i-staged', 'Staged step', { decision_pending: true, decision_staged: true }),
          link('i-asking', 'Asking step', { decision_pending: true }),
          link('i-sent', 'Sent step', { pending_agent_action: true }),
          link('i-plain', 'Plain step', {}),
        ],
      });
      return { ...makeResult([task]), spec: { ...makeResult([]).spec, entity_types: ['agent_task'] } };
    };

    it('carries the decision, staged and sent marks onto the drawn item', () => {
      const scene = buildConstellationScene(taskView(), { mode: 'clusters' });
      const byName = (name: string) => scene.nodes.find((node) => node.displayName === name);
      expect(byName('Staged step')?.isVirtualHub).toBe(true);
      expect(nodeStateRing(byName('Staged step')!)).toBe('staged');
      expect(nodeStateRing(byName('Asking step')!)).toBe('decision');
      expect(nodeStateRing(byName('Sent step')!)).toBe('sent');
      expect(nodeStateRing(byName('Plain step')!)).toBeNull();
      expect(byName('Staged step')?.decisionStaged).toBe(true);
      expect(byName('Asking step')?.decisionStaged).toBe(false);
    });

    it('draws the green ring and dot on the staged item, the amber ring on the item that asks, and neither on a plain one', () => {
      render(<ConstellationView result={taskView()} navigation={{}} onGraphChanged={vi.fn()} />);
      const node = (name: RegExp) => screen.getByRole('button', { name });
      const halo = (name: RegExp) => node(name).querySelector('.constellation-node__halo');
      expect(halo(/Staged step/)?.classList.contains('constellation-node__halo--staged')).toBe(true);
      expect(halo(/Staged step/)?.classList.contains('is-hidden')).toBe(false);
      expect(node(/Staged step/).querySelector('.constellation-node__staged-dot')).not.toBeNull();
      expect(halo(/Asking step/)?.classList.contains('is-hidden')).toBe(false);
      expect(halo(/Asking step/)?.classList.contains('constellation-node__halo--staged')).toBe(false);
      expect(halo(/Sent step/)?.classList.contains('constellation-node__halo--submitted')).toBe(true);
      expect(halo(/Plain step/)?.classList.contains('is-hidden')).toBe(true);
      expect(node(/Plain step/).querySelector('.constellation-node__staged-dot')).toBeNull();
    });

    it('gives the same marks to the item the list builds from the link, so a row and its node agree', () => {
      const link = taskView().nodes[0].links!.find((candidate) => candidate.entity_id === 'i-staged')!;
      const item = listItemFromLink(link, new Set());
      expect(item.decisionPending).toBe(true);
      expect(item.decisionStaged).toBe(true);
      expect(nodeStateRing(item)).toBe('staged');
      expect(listItemFromLink({ ...link, decision_staged: undefined, decision_pending: undefined, pending_agent_action: true }, new Set()).pendingAgentAction).toBe(true);
    });
  });

  it('gives a staged answer its own ring state, below a sent answer and above an open question', () => {
    const base = { entityType: 'checklist_item', waitingOnUser: true, workState: 'waiting_user', decisionPending: true };
    expect(nodeStateRing({ ...base, decisionStaged: true })).toBe('staged');
    expect(nodeStateRing(base)).toBe('decision');
    expect(nodeStateRing({ ...base, decisionStaged: true, pendingAgentAction: true })).toBe('sent');
    expect(nodeStateRing({ ...base, decisionStaged: true, workState: 'done' })).toBeNull();
    expect(nodeStateRing({ ...base, decisionPending: false, decisionStaged: true })).toBeNull();
  });

  it('draws the 3D halo of a staged answer in the theme success color instead of the warning color', () => {
    const palette = {
      warningColor: new THREE.Color('#f59e0b'),
      ruleColorMap: { success: new THREE.Color('#16a34a') },
      processingBase: new THREE.Color('#7c3aed'),
      processingAccent: new THREE.Color('#8fb6ff'),
      pausedColor: new THREE.Color('#748299'),
      primaryColor: new THREE.Color('#2563eb'),
      bgColor: new THREE.Color('#ffffff'),
    } as unknown as ResolvedConstellationPalette;
    const node = (decisionStaged: boolean) => ({
      entityType: 'checklist_item', form: 'orb', tone: 'attention', radius: 14, isFocal: false, isFinished: false,
      waitingOnUser: true, workState: 'waiting_user', decisionPending: true, decisionStaged, pendingAgentAction: false,
    }) as unknown as ConstellationNode;
    const options = { hasGlowTexture: false, prefersReducedMotion: true };
    const staged = computeOrbVisuals(node(true), palette, options);
    const asking = computeOrbVisuals(node(false), palette, options);
    expect(staged.needsWarningHalo).toBe(true);
    expect(staged.haloColor.getHexString()).toBe(palette.ruleColorMap.success.getHexString());
    expect(asking.haloColor.getHexString()).toBe(palette.warningColor.getHexString());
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
        entityTypeKeys={new Set()}
        expandedLinksByKey={{}}
        onToggleLinksExpanded={vi.fn()}
        onSelectLink={vi.fn()}
        onOpenNode={vi.fn()}
      />,
    );
    expect(screen.getAllByText('Answer staged')).toHaveLength(1);
  });
});
