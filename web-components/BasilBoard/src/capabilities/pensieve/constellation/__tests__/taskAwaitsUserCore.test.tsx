import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ConstellationView from '../ConstellationView';
import ConstellationLegend from '../ConstellationLegend';
import { NodeStateSwatch } from '../ConstellationHeaderParts';
import { computeOrbVisuals, type ResolvedConstellationPalette } from '../constellation3dVisuals';
import { taskAwaitsUser } from '../constellationNodeModel';
import type { ConstellationNode } from '../constellationScene';
import type { GraphViewNode, GraphViewResult } from '../../pensieveApi';

vi.mock('../../../../services/bridge', () => ({ openExternalUrl: vi.fn() }));

function makeNode(id: string, name: string, overrides: Partial<GraphViewNode> = {}): GraphViewNode {
  return {
    id,
    entity_type: 'agent_task',
    display_name: name,
    source_record_id: `root-${id}`,
    summary: '',
    work_state: 'in_progress',
    waiting_on_user: false,
    owner_session_id: `root-${id}`,
    priority_num: null,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: 0,
    attributes: {},
    group_keys: ['in_progress'],
    links: [],
    ...overrides,
  };
}

function makeResult(nodes: GraphViewNode[]): GraphViewResult {
  return {
    spec: { title: 'All Open Work', layout: 'constellation_3d', entity_types: ['agent_task', 'todo'], group_by_mode: 'work_state', include_edges: true },
    nodes,
    edges: [],
    groups: [],
    stats: { node_count: nodes.length, edge_count: 0, waiting_on_user_count: 0, group_count: 1 },
    coverage_warnings: [],
  };
}

const coreOf = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.constellation-node__core');

afterEach(() => cleanup());

describe('taskAwaitsUser', () => {
  it('is true only for an unfinished agent task that waits on the user', () => {
    expect(taskAwaitsUser({ entityType: 'agent_task', waitingOnUser: true, workState: 'waiting_user' })).toBe(true);
    expect(taskAwaitsUser({ entityType: 'agent_task', waitingOnUser: false, workState: 'in_progress' })).toBe(false);
    expect(taskAwaitsUser({ entityType: 'agent_task', waitingOnUser: true, workState: 'done' })).toBe(false);
    expect(taskAwaitsUser({ entityType: 'checklist_item', waitingOnUser: true, workState: 'waiting_user' })).toBe(false);
    expect(taskAwaitsUser({ entityType: 'todo', waitingOnUser: true, workState: 'waiting_user' })).toBe(false);
  });
});

describe('yellow core in the 2D map', () => {
  it('shows the core with an exclamation mark on a task that waits on the user, and hides it on the rest', () => {
    render(
      <ConstellationView
        result={makeResult([
          makeNode('w', 'Approval task', { work_state: 'waiting_user', waiting_on_user: true }),
          makeNode('r', 'Running task'),
          makeNode('d', 'Finished task', { work_state: 'done', waiting_on_user: true, group_keys: ['done'] }),
          makeNode('t', 'Waiting todo', { entity_type: 'todo', work_state: 'waiting_user', waiting_on_user: true }),
        ])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    expect(coreOf(/Approval task/)?.classList.contains('is-active')).toBe(true);
    expect(coreOf(/Approval task/)?.textContent).toContain('!');
    expect(coreOf(/Running task/)?.classList.contains('is-active')).toBe(false);
    expect(coreOf(/Finished task/)?.classList.contains('is-active')).toBe(false);
    expect(coreOf(/Waiting todo/)).toBeNull();
  });

  it('keeps the amber ring on a waiting task beside its core, and does not ring it as running', () => {
    render(
      <ConstellationView
        result={makeResult([makeNode('w', 'Approval task', { work_state: 'waiting_user', waiting_on_user: true })])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    const halo = screen.getByRole('button', { name: /Approval task/ }).querySelector('.constellation-node__halo');
    expect(halo?.classList.contains('is-hidden')).toBe(false);
    expect(halo?.classList.contains('constellation-node__halo--running')).toBe(false);
  });
});

describe('yellow core in the 3D map', () => {
  const palette = {
    isLightTheme: false,
    bgColor: new THREE.Color('#0d1833'),
    primaryColor: new THREE.Color('#3366ff'),
    secondaryColor: new THREE.Color('#99aabb'),
    warningColor: new THREE.Color('#f59e0b'),
    processingAccent: new THREE.Color('#ddd6fe'),
    processingBase: new THREE.Color('#7c3aed'),
    ruleColorMap: {},
  } as unknown as ResolvedConstellationPalette;
  const options = { hasGlowTexture: true, prefersReducedMotion: false };

  function orbNode(overrides: Partial<ConstellationNode>): ConstellationNode {
    return {
      id: 'n',
      entityType: 'agent_task',
      workState: 'waiting_user',
      waitingOnUser: true,
      severityNum: null,
      priorityNum: null,
      pendingAgentAction: false,
      isFocal: false,
      isFinished: false,
      form: 'orb',
      tone: 'active',
      radius: 14,
      ...overrides,
    } as unknown as ConstellationNode;
  }

  it('gives a task that waits on the user a core in the warning color with a mark in the background color', () => {
    const visuals = computeOrbVisuals(orbNode({}), palette, options);
    expect(visuals.awaitsUser).toBe(true);
    expect(visuals.coreColor.getHexString()).toBe('f59e0b');
    expect(visuals.coreMarkColor.getHexString()).toBe('0d1833');
  });

  it('gives no core to a running task, a finished task, or an item that is not a task', () => {
    for (const quiet of [
      orbNode({ workState: 'in_progress', waitingOnUser: false }),
      orbNode({ workState: 'done', isFinished: true }),
      orbNode({ entityType: 'checklist_item' }),
    ]) {
      expect(computeOrbVisuals(quiet, palette, options).awaitsUser).toBe(false);
    }
  });
});

describe('yellow core styles and shader', () => {
  const css = readFileSync(resolve(__dirname, '../ConstellationView.css'), 'utf8');
  const shader = readFileSync(resolve(__dirname, '../constellationOrbShader.ts'), 'utf8');

  it('uses the warning token for the core and stops its fade for reduced motion', () => {
    expect(css).toMatch(/\.constellation-node__core-disk \{[^}]*fill: var\(--warning-base/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced.slice(0, reduced.indexOf('}\n}'))).toContain('.constellation-node__core');
  });

  it('draws the core in the orb shader from a strength uniform that is zero for every other orb', () => {
    expect(shader).toContain('uniform float uCoreStrength;');
    expect(shader).toContain('if (uCoreStrength > 0.001)');
  });
});

describe('yellow core in the key and in lists beside the map', () => {
  it('explains the core in the map key', () => {
    render(<ConstellationLegend nodes={[{ entityType: 'agent_task' }]} />);
    expect(screen.getByText('Task waiting on you')).toBeTruthy();
  });

  it('puts the core on a waiting task swatch only', () => {
    const base = { entityType: 'agent_task', decisionPending: false, decisionStaged: false, pendingAgentAction: false };
    const { container, rerender } = render(<NodeStateSwatch node={{ ...base, waitingOnUser: true, workState: 'waiting_user' }} />);
    expect(container.querySelector('.constellation-state-swatch__core')).not.toBeNull();
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('Task waiting on you');
    rerender(<NodeStateSwatch node={{ ...base, waitingOnUser: false, workState: 'in_progress' }} />);
    expect(container.querySelector('.constellation-state-swatch__core')).toBeNull();
  });
});
