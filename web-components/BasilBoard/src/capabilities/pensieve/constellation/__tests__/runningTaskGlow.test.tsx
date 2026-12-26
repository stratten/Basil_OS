import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ConstellationView from '../ConstellationView';
import { isPausedAgentTask, isRunningAgentTask, nodeStateRing } from '../constellationNodeModel';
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

const glowOf = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.constellation-node__running-glow');
const haloOf = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.constellation-node__halo');

afterEach(() => cleanup());

describe('running task glow', () => {
  it('counts only an agent task that is in progress as running', () => {
    expect(isRunningAgentTask({ entityType: 'agent_task', workState: 'in_progress' })).toBe(true);
    expect(isRunningAgentTask({ entityType: 'agent_task', workState: 'waiting_user' })).toBe(false);
    expect(isRunningAgentTask({ entityType: 'agent_task', workState: 'done' })).toBe(false);
    expect(isRunningAgentTask({ entityType: 'agent_task', workState: null })).toBe(false);
    expect(isRunningAgentTask({ entityType: 'todo', workState: 'in_progress' })).toBe(false);
  });

  it('glows a running task in the 2D map and rings it in the processing color', () => {
    render(<ConstellationView result={makeResult([makeNode('a', 'Running task')])} navigation={{}} onGraphChanged={vi.fn()} />);
    expect(glowOf(/Running task/)?.classList.contains('is-running')).toBe(true);
    expect(haloOf(/Running task/)?.classList.contains('constellation-node__halo--running')).toBe(true);
    expect(haloOf(/Running task/)?.classList.contains('is-pulsing')).toBe(true);
  });

  it('leaves finished, waiting, and non-task items without the running glow', () => {
    render(
      <ConstellationView
        result={makeResult([
          makeNode('d', 'Finished task', { work_state: 'done', group_keys: ['done'] }),
          makeNode('w', 'Waiting task', { work_state: 'waiting_user', waiting_on_user: true }),
          makeNode('t', 'Running todo', { entity_type: 'todo' }),
        ])}
        navigation={{}}
        onGraphChanged={vi.fn()}
      />,
    );
    expect(glowOf(/Finished task/)?.classList.contains('is-running')).toBe(false);
    expect(glowOf(/Waiting task/)?.classList.contains('is-running')).toBe(false);
    expect(glowOf(/Running todo/)).toBeNull();
    expect(haloOf(/Finished task/)?.classList.contains('constellation-node__halo--running')).toBe(false);
  });
});

describe('paused task ring', () => {
  it('splits a paused task out of running, and leaves every other task and item alone', () => {
    expect(isRunningAgentTask({ entityType: 'agent_task', workState: 'in_progress', paused: true })).toBe(false);
    expect(isPausedAgentTask({ entityType: 'agent_task', workState: 'in_progress', paused: true })).toBe(true);
    expect(isPausedAgentTask({ entityType: 'agent_task', workState: 'in_progress' })).toBe(false);
    expect(isPausedAgentTask({ entityType: 'agent_task', workState: 'done', paused: true })).toBe(false);
    expect(isPausedAgentTask({ entityType: 'todo', workState: 'in_progress', paused: true })).toBe(false);
    expect(nodeStateRing({ entityType: 'agent_task', workState: 'in_progress', paused: true, waitingOnUser: false })).toBe('paused');
    expect(nodeStateRing({ entityType: 'agent_task', workState: 'in_progress', waitingOnUser: false })).toBe('running');
  });

  it('draws a paused task with the running glow and ring in gray, not the processing color', () => {
    render(<ConstellationView result={makeResult([makeNode('p', 'Paused task', { paused: true })])} navigation={{}} onGraphChanged={vi.fn()} />);
    expect(glowOf(/Paused task/)?.classList.contains('is-running')).toBe(true);
    expect(glowOf(/Paused task/)?.classList.contains('is-paused')).toBe(true);
    expect(haloOf(/Paused task/)?.classList.contains('constellation-node__halo--paused')).toBe(true);
    expect(haloOf(/Paused task/)?.classList.contains('constellation-node__halo--running')).toBe(false);
  });

  it('colors the gray from the secondary text token in the glow, ring, and swatch', () => {
    const css = readFileSync(resolve(__dirname, '../ConstellationView.css'), 'utf8');
    expect(css).toMatch(/\.constellation-node__halo--paused \{[^}]*stroke: var\(--text-secondary\)/);
    expect(css).toMatch(/\.constellation-node__running-glow\.is-paused \{[^}]*fill: var\(--text-secondary\)/);
    expect(css).toMatch(/\.constellation-state-swatch--paused \{[^}]*border-color: var\(--text-secondary\)/);
  });
});

describe('unread dot', () => {
  const dotOf = (name: RegExp) => screen.getByRole('button', { name }).querySelector('[data-testid="constellation-node-unread-dot"]');

  it('puts a blue dot on a task with an unread update and names it for assistive technology', () => {
    render(<ConstellationView result={makeResult([makeNode('u', 'Unread task', { work_state: 'done', group_keys: ['done'], unread: true })])} navigation={{}} onGraphChanged={vi.fn()} />);
    expect(dotOf(/Unread task/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Unread task.*unread update/ })).toBeTruthy();
  });

  it('draws no dot on a task that was viewed', () => {
    render(<ConstellationView result={makeResult([makeNode('v', 'Viewed task', { work_state: 'done', group_keys: ['done'] })])} navigation={{}} onGraphChanged={vi.fn()} />);
    expect(dotOf(/Viewed task/)).toBeNull();
  });

  it('fills the dot from the secondary token, ringed in the background color', () => {
    const css = readFileSync(resolve(__dirname, '../ConstellationView.css'), 'utf8');
    expect(css).toMatch(/\.constellation-node__unread-dot \{[^}]*fill: var\(--secondary\)[^}]*stroke: var\(--background-primary\)/);
    expect(css).toMatch(/\.constellation-state-swatch__unread \{[^}]*background: var\(--secondary\)/);
  });
});

describe('running task glow styles', () => {
  const css = readFileSync(resolve(__dirname, '../ConstellationView.css'), 'utf8');

  it('uses the status bubble processing color token and stops animating for reduced motion', () => {
    expect(css).toMatch(/\.constellation-node__running-glow \{[^}]*fill: var\(--processing-base/);
    expect(css).toMatch(/\.constellation-node__halo--running \{[^}]*stroke: var\(--processing-base/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced.slice(0, reduced.indexOf('}\n}'))).toContain('.constellation-node__running-glow.is-running');
  });
});
